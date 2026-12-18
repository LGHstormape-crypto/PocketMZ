
    const __pmzCfg = __pmzReadPluginFixesCfg();
    const __pmzReport = { engine: __pmzEng, applied: [], skipped: [], disabled: [], failed: [] };
    for (const spec of __pmzFixes) {
        const id = String(spec.id).toLowerCase();
        const engines = Array.isArray(spec.engines) ? spec.engines : ["mv", "mz"];
        if (!engines.includes(__pmzEng)) {
            __pmzReport.skipped.push(id);
            continue;
        }
        let enabled;
        if (__pmzCfg.disable.has(id)) {
            __pmzReport.disabled.push(id);
            continue;
        } else if (__pmzCfg.enable.has(id)) {
            enabled = true;
        } else {
            enabled = spec.defaultEnabled !== false;
        }
        if (!enabled) {
            __pmzReport.disabled.push(id);
            continue;
        }
        let okDetect = true;
        if (typeof spec.detect === "function") {
            try {
                okDetect = !!spec.detect();
            } catch (err) {
                __pmzReport.failed.push({ id, stage: "detect", error: String(err && err.message ? err.message : err) });
                try { console.error("[PMZ-FIXES] detect failed:", id, err && err.stack ? err.stack : err); } catch (_) {}
                continue;
            }
        }
        if (!okDetect) {
            __pmzReport.skipped.push(id);
            continue;
        }
        try {
            spec.apply();
            __pmzReport.applied.push(id);
        } catch (err) {
            __pmzReport.failed.push({ id, stage: "apply", error: String(err && err.message ? err.message : err) });
            try { console.error("[PMZ-FIXES] apply failed:", id, err && err.stack ? err.stack : err); } catch (_) {}
        }
    }
    globalThis.__pmzFixReport = Object.freeze({
        engine: __pmzReport.engine,
        applied: Object.freeze(__pmzReport.applied.slice()),
        skipped: Object.freeze(__pmzReport.skipped.slice()),
        disabled: Object.freeze(__pmzReport.disabled.slice()),
        failed: Object.freeze(__pmzReport.failed.slice()),
    });
    try {
        console.log("[PMZ-FIXES] engine=" + __pmzReport.engine
            + " applied=" + __pmzReport.applied.length
            + " skipped=" + __pmzReport.skipped.length
            + " disabled=" + __pmzReport.disabled.length
            + " failed=" + __pmzReport.failed.length
            + " ids=[" + __pmzReport.applied.join(",") + "]");
    } catch (_) {}
})();
