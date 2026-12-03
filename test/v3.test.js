import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { runCli } from "../src/cli.js";
import { inspectDomainService } from "../src/index.js";

describe("v3 single-domain CLI and inspector", () => {
    let tmpDir;
    let systemdDir;
    let appDir;

    before(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "us-v3-test-"));
        systemdDir = path.join(tmpDir, "systemd");
        appDir = path.join(tmpDir, "appointment-notifier");

        fs.mkdirSync(systemdDir, { recursive: true });
        fs.mkdirSync(appDir, { recursive: true });

        fs.writeFileSync(path.join(appDir, ".env"), "PORT=3000\n");
        fs.writeFileSync(path.join(appDir, "package.json"), JSON.stringify({
            name: "appointment-notifier",
            version: "1.4.0"
        }));

        fs.writeFileSync(path.join(systemdDir, "appointment.keshavsoft.com.service"), `
[Unit]
Description=Appointment Notifier Node Service
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=${appDir.replace(/\\/g, "/")}
ExecStart=/usr/bin/node app.js
Restart=always
RestartSec=5s

[Install]
WantedBy=multi-user.target
        `.trim());
    });

    after(() => {
        if (tmpDir && fs.existsSync(tmpDir)) {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test("blocks direct usage with no domain argument", () => {
        let errors = "";
        const origErr = console.error;
        console.error = (msg) => { errors += msg + "\n"; };

        try {
            const code = runCli(["--systemd-dir", systemdDir]);
            assert.equal(code, 1);
            assert.match(errors, /Boss, you need to supply a valid domain name\./);
        } finally {
            console.error = origErr;
        }
    });

    test("rejects more than 1 positional parameter", () => {
        let errors = "";
        const origErr = console.error;
        console.error = (msg) => { errors += msg + "\n"; };

        try {
            const code = runCli(["appointment.keshavsoft.com", "extra-arg", "--systemd-dir", systemdDir]);
            assert.equal(code, 1);
            assert.match(errors, /Expects only 1 parameter/);
        } finally {
            console.error = origErr;
        }
    });

    test("returns full domain story for valid domain", () => {
        let logged = "";
        const origLog = console.log;
        console.log = (msg) => { logged += msg + "\n"; };

        try {
            const code = runCli(["appointment.keshavsoft.com", "--systemd-dir", systemdDir]);
            assert.equal(code, 0);
            assert.match(logged, /Domain Story: appointment\.keshavsoft\.com/);
            assert.match(logged, /appointment\.keshavsoft\.com\.service/);
            assert.match(logged, /3000 \(WorkingDirectory\/\.env\)/);
            assert.match(logged, /appointment-notifier \(1\.4\.0\)/);
            assert.match(logged, /\[Service\]/);
        } finally {
            console.log = origLog;
        }
    });

    test("resolves short subdomain name and outputs JSON", () => {
        const result = inspectDomainService("appointment", { systemdDir });
        assert.equal(result.found, true);
        assert.equal(result.unitName, "appointment.keshavsoft.com.service");
        assert.equal(result.port, 3000);
        assert.equal(result.workingDirectoryExists, true);
        assert.equal(result.packageInfo.name, "appointment-notifier");
    });

    test("returns exit code 1 when domain service does not exist", () => {
        let errors = "";
        const origErr = console.error;
        console.error = (msg) => { errors += msg + "\n"; };

        try {
            const code = runCli(["missing.keshavsoft.com", "--systemd-dir", systemdDir]);
            assert.equal(code, 1);
            assert.match(errors, /Domain Not Found/);
        } finally {
            console.error = origErr;
        }
    });
});
