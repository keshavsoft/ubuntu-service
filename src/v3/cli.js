import { inspectDomainService } from "./service.js";

export function printHelp() {
    console.log(`
ubuntu-service (v3) — Single-domain systemd service inspector

Usage:
  npx ubuntu-service <domain> [options]
  us <domain> [options]

Arguments:
  <domain>             Required domain or service name (only 1 parameter accepted)

Options:
  --systemd-dir <path> Custom systemd unit directory (defaults to /etc/systemd/system)
  --json               Output machine-readable JSON
  -h, --help           Show this help message

Examples:
  npx ubuntu-service appointment.keshavsoft.com
  npx ubuntu-service lab14.keshavsoft.com --json
`);
}

function formatLiveState(live) {
    if (!live || !live.available) {
        return "⚪ unqueried (systemctl unavailable)";
    }
    if (live.isActive) {
        return `🟢 active (${live.subState || "running"})`;
    }
    if (live.activeState === "failed") {
        return `🔴 failed (${live.subState || "failed"})`;
    }
    return `🟡 ${live.activeState || "inactive"} (${live.subState || "dead"})`;
}

export function runCli(argv = process.argv.slice(2)) {
    const isHelp = argv.includes("-h") || argv.includes("--help");
    if (isHelp) {
        printHelp();
        return 0;
    }

    const isJson = argv.includes("--json");

    let systemdDir = null;
    const sysIdx = argv.indexOf("--systemd-dir");
    if (sysIdx !== -1 && argv[sysIdx + 1]) {
        systemdDir = argv[sysIdx + 1];
    }

    const positionalArgs = argv.filter((arg, i) => {
        if (arg.startsWith("-")) return false;
        if (i > 0 && argv[i - 1] === "--systemd-dir") return false;
        return true;
    });

    if (positionalArgs.length === 0) {
        const msg = "Boss, you need to supply a valid domain name.";
        if (isJson) {
            console.error(JSON.stringify({ error: msg }, null, 2));
        } else {
            console.error(`\n❌ ${msg}`);
            console.error(`Usage: npx ubuntu-service <domain>\n`);
        }
        return 1;
    }

    if (positionalArgs.length > 1) {
        const msg = `Expects only 1 parameter (<domain>), received ${positionalArgs.length}: ${positionalArgs.join(" ")}`;
        if (isJson) {
            console.error(JSON.stringify({ error: msg }, null, 2));
        } else {
            console.error(`\n❌ ${msg}`);
            console.error(`Usage: npx ubuntu-service <domain>\n`);
        }
        return 1;
    }

    const domain = positionalArgs[0];
    const info = inspectDomainService(domain, { systemdDir });

    if (isJson) {
        console.log(JSON.stringify(info, null, 2));
        return info.found ? 0 : 1;
    }

    if (!info.found) {
        console.error(`\n===============================================================`);
        console.error(` 🔍 ubuntu-service (v3) — Domain Not Found`);
        console.error(`===============================================================`);
        console.error(` 🌐 Domain:      ${info.domain}`);
        console.error(` ❌ Status:      ${info.message}`);
        console.error(` 📂 Searched:    ${info.searchedDirs.join(", ")}`);
        console.error(`===============================================================\n`);
        return 1;
    }

    const live = info.liveStatus || {};
    console.log(`\n===============================================================`);
    console.log(` 🎯 ubuntu-service (v3) — Domain Story: ${info.domain}`);
    console.log(`===============================================================`);
    console.log(` 🎯 Service Unit:  ${info.unitName}`);
    console.log(` 📄 Unit File:     ${info.filePath}`);
    console.log(` ⚡ State:         ${formatLiveState(live)}`);
    if (live.pid) console.log(` 🆔 Main PID:      ${live.pid}`);
    if (live.memory) console.log(` 💾 Memory:        ${live.memory}`);
    console.log(` 🌐 Port:          ${info.port ? `${info.port} (${info.portSource})` : "not detected"}`);
    console.log(` 📁 WorkingDir:    ${info.workingDirectory || "-"} ${info.workingDirectory ? (info.workingDirectoryExists ? "✅" : "❌ (missing)") : ""}`);
    if (info.packageInfo) {
        console.log(` 📦 Package:       ${info.packageInfo.name || "-"} (${info.packageInfo.version || "-"})`);
    }
    console.log(` 👤 User:          ${info.user}`);
    if (info.restart) {
        console.log(` 🔄 Restart:       ${info.restart}${info.restartSec ? ` (${info.restartSec})` : ""}`);
    }
    console.log(` 🚀 ExecStart:     ${info.execStart || "-"}`);
    if (info.description) console.log(` 📝 Description:   ${info.description}`);
    console.log(`---------------------------------------------------------------`);
    console.log(` 📜 Unit Content:`);
    console.log(info.rawContent.trim());
    console.log(`===============================================================\n`);

    return 0;
}
