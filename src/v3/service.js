import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

export const DEFAULT_SYSTEMD_DIRS = [
    "/etc/systemd/system",
    "/run/systemd/system",
    "/usr/lib/systemd/system",
    "/lib/systemd/system"
];

function parseServiceFile(filePath) {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, "utf-8");
    const lines = content.split(/\r?\n/);
    const result = { Unit: {}, Service: {}, Install: {}, raw: content };
    let currentSection = null;

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#") || line.startsWith(";")) continue;

        const sectionMatch = line.match(/^\[(.*?)\]$/);
        if (sectionMatch) {
            currentSection = sectionMatch[1];
            if (!result[currentSection]) result[currentSection] = {};
            continue;
        }

        const eqIdx = line.indexOf("=");
        if (eqIdx !== -1 && currentSection) {
            const key = line.slice(0, eqIdx).trim();
            let value = line.slice(eqIdx + 1).trim();
            if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
                value = value.slice(1, -1);
            }
            if (result[currentSection][key] !== undefined) {
                if (Array.isArray(result[currentSection][key])) {
                    result[currentSection][key].push(value);
                } else {
                    result[currentSection][key] = [result[currentSection][key], value];
                }
            } else {
                result[currentSection][key] = value;
            }
        }
    }
    return result;
}

function getServiceLiveStatus(unitName) {
    try {
        execSync("which systemctl", { stdio: "pipe" });
    } catch {
        return {
            available: false,
            activeState: "unknown",
            subState: "unknown",
            pid: null,
            memory: null,
            uptime: null,
            raw: "systemctl not available on this platform"
        };
    }

    try {
        const showOutput = execSync(
            `systemctl show ${unitName} --property=ActiveState,SubState,MainPID,ExecMainStartTimestamp,MemoryCurrent`,
            { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] }
        );

        const props = {};
        for (const line of showOutput.split(/\r?\n/)) {
            const eq = line.indexOf("=");
            if (eq !== -1) props[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
        }

        const activeState = props.ActiveState || "unknown";
        const subState = props.SubState || "unknown";
        const mainPid = props.MainPID ? parseInt(props.MainPID, 10) : 0;

        let memoryFormatted = null;
        if (props.MemoryCurrent && props.MemoryCurrent !== "[not set]") {
            const bytes = parseInt(props.MemoryCurrent, 10);
            if (!isNaN(bytes) && bytes > 0) {
                memoryFormatted = (bytes / (1024 * 1024)).toFixed(1) + " MB";
            }
        }

        return {
            available: true,
            isActive: activeState === "active",
            activeState,
            subState,
            pid: mainPid > 0 ? mainPid : null,
            memory: memoryFormatted,
            uptime: props.ExecMainStartTimestamp || null
        };
    } catch (error) {
        return {
            available: true,
            isActive: false,
            activeState: "error",
            subState: "error",
            pid: null,
            memory: null,
            error: error.message
        };
    }
}

function readPortFromEnvPath(envPath) {
    if (!envPath || typeof envPath !== "string") return null;
    const cleanPath = envPath.replace(/^-/, "").trim();
    if (!cleanPath || !fs.existsSync(cleanPath)) return null;
    try {
        const content = fs.readFileSync(cleanPath, "utf-8");
        const m = content.match(/^\s*(?:PORT|APP_PORT|SERVER_PORT|LISTEN_PORT)\s*=\s*['"]?(\d{2,5})['"]?/m);
        return m ? parseInt(m[1], 10) : null;
    } catch {
        return null;
    }
}

function resolvePortWithSource(parsedConfig, workingDir) {
    const service = parsedConfig?.Service || {};

    const envs = Array.isArray(service.Environment)
        ? service.Environment
        : service.Environment ? [service.Environment] : [];
    for (const entry of envs) {
        const m = String(entry).match(/(?:PORT|LISTEN_PORT|APP_PORT)\s*=\s*(\d{2,5})/i);
        if (m) {
            return { port: parseInt(m[1], 10), portSource: "Environment directive" };
        }
    }

    const execStart = Array.isArray(service.ExecStart)
        ? service.ExecStart.join(" ")
        : String(service.ExecStart || "");
    const execPort = execStart.match(/(?:PORT\s*=\s*|--port(?:=|\s+)|-p\s+)(\d{2,5})/i);
    if (execPort) {
        return { port: parseInt(execPort[1], 10), portSource: "ExecStart argument" };
    }

    const execEnvFile = execStart.match(/--env-file\s*=\s*([^\s"']+)|--env-file\s+([^\s"']+)/i);
    if (execEnvFile) {
        const envPath = execEnvFile[1] || execEnvFile[2];
        const port = readPortFromEnvPath(envPath);
        if (port) {
            return { port, portSource: `ExecStart --env-file (${envPath})` };
        }
    }

    const envFiles = Array.isArray(service.EnvironmentFile)
        ? service.EnvironmentFile
        : service.EnvironmentFile ? [service.EnvironmentFile] : [];
    for (const rawFile of envFiles) {
        const port = readPortFromEnvPath(rawFile);
        if (port) {
            return { port, portSource: `EnvironmentFile (${rawFile})` };
        }
    }

    if (workingDir) {
        const port = readPortFromEnvPath(path.join(workingDir, ".env"));
        if (port) {
            return { port, portSource: "WorkingDirectory/.env" };
        }
    }

    return { port: null, portSource: null };
}

function readPackageInfo(workingDir) {
    if (!workingDir || !fs.existsSync(workingDir)) return null;
    const pkgPath = path.join(workingDir, "package.json");
    if (!fs.existsSync(pkgPath)) return null;
    try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
        return {
            name: pkg.name || null,
            version: pkg.version || null
        };
    } catch {
        return null;
    }
}

/**
 * Inspects a single systemd service strictly by the supplied domain name.
 * Performs no automatic directory/cwd detection.
 *
 * @param {string} domain - Domain or unit base name (e.g. "appointment.keshavsoft.com")
 * @param {object} [options] - Optional { systemdDir }
 * @returns {object} Domain service story
 */
export function inspectDomainService(domain, options = {}) {
    const clean = String(domain || "").trim().toLowerCase().replace(/\.service$/i, "");
    if (!clean) {
        throw new Error("Boss, you need to supply a valid domain name.");
    }

    const dirsToScan = options.systemdDir
        ? [path.resolve(options.systemdDir)]
        : DEFAULT_SYSTEMD_DIRS;

    const candidateNames = clean.includes(".")
        ? [`${clean}.service`]
        : [`${clean}.service`, `${clean}.keshavsoft.com.service`];

    let matchedFile = null;
    let matchedDir = null;

    for (const dir of dirsToScan) {
        if (!fs.existsSync(dir)) continue;
        for (const candidate of candidateNames) {
            const fullPath = path.join(dir, candidate);
            if (fs.existsSync(fullPath)) {
                matchedFile = fullPath;
                matchedDir = dir;
                break;
            }
        }
        if (matchedFile) break;
    }

    if (!matchedFile) {
        return {
            found: false,
            domain: clean,
            candidateUnits: candidateNames,
            searchedDirs: dirsToScan,
            message: `No systemd service found for '${clean}' (checked: ${candidateNames.join(", ")})`
        };
    }

    const unitName = path.basename(matchedFile);
    const parsed = parseServiceFile(matchedFile);
    const unit = parsed?.Unit || {};
    const service = parsed?.Service || {};
    const workingDir = service.WorkingDirectory || null;
    const workingDirectoryExists = workingDir ? fs.existsSync(workingDir) : false;
    const { port, portSource } = resolvePortWithSource(parsed, workingDir);
    const packageInfo = readPackageInfo(workingDir);
    const liveStatus = getServiceLiveStatus(unitName);

    return {
        found: true,
        domain: unitName.replace(/\.service$/i, ""),
        unitName,
        filePath: matchedFile,
        systemdDir: matchedDir,
        description: unit.Description || null,
        after: unit.After || null,
        user: service.User || "root",
        type: service.Type || null,
        restart: service.Restart || null,
        restartSec: service.RestartSec || null,
        workingDirectory: workingDir,
        workingDirectoryExists,
        execStart: service.ExecStart || null,
        environment: service.Environment || null,
        environmentFile: service.EnvironmentFile || null,
        port,
        portSource,
        packageInfo,
        liveStatus,
        unitSections: {
            Unit: unit,
            Service: service,
            Install: parsed?.Install || {}
        },
        rawContent: parsed?.raw || ""
    };
}
