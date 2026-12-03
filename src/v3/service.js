import fs from "node:fs";
import path from "node:path";
import { parseServiceFile, detectPort } from "../v2/parser.js";
import { getServiceLiveStatus } from "../v1/systemctl.js";

export const DEFAULT_SYSTEMD_DIRS = [
    "/etc/systemd/system",
    "/run/systemd/system",
    "/usr/lib/systemd/system",
    "/lib/systemd/system"
];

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

    const fallbackPort = detectPort(parsedConfig, workingDir);
    if (fallbackPort) {
        return { port: fallbackPort, portSource: "WorkingDirectory/.env" };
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
