/**
 * NextAI Runtime v2.4 Fast Unit Test Suite (`tests/runtime-unit.test.mjs`)
 * Executed automatically by `scripts/runtime-verifier.mjs` for `unit_tests_pass` code verification checks.
 */

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  computeArtifactCatalogSha256,
  computeMachineCheckAttestation,
  loadFailClosedAttestationSecret,
} from "../scripts/runtime-verifier.mjs";

test("unit-1: computeArtifactCatalogSha256 is order-independent and changes when any artifact hash or role changes", () => {
  const a1 = {
    artifact_role: "primary_report",
    output_relative_path: "BUSINESS DATA/OUT/Report_A.md",
    sha256: "a".repeat(64),
    validation_result: { valid: true },
  };
  const a2 = {
    artifact_role: "verification_log",
    output_relative_path: "BUSINESS DATA/OUT/Log_A.md",
    sha256: "b".repeat(64),
    validation_result: { valid: true },
  };
  const h1 = computeArtifactCatalogSha256([a1, a2]);
  const h2 = computeArtifactCatalogSha256([a2, a1]);
  assert.equal(h1, h2, "Catalog digest must be invariant to artifact ordering");

  const a2Modified = { ...a2, sha256: "c".repeat(64) };
  const h3 = computeArtifactCatalogSha256([a1, a2Modified]);
  assert.notEqual(h1, h3, "Changing any artifact SHA must change catalog digest");

  const a2Superseded = { ...a2, validation_result: { valid: true, superseded_by_epoch: 2 } };
  const h4 = computeArtifactCatalogSha256([a1, a2Superseded]);
  assert.notEqual(h1, h4, "Superseded artifacts must not be counted in active catalog digest");
});

test("unit-2: attestation secret is cryptographically generated & HMAC signature is deterministic per key", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-unit-att-"));
  const prevEnv = process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
  delete process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
  try {
    const s1 = loadFailClosedAttestationSecret(tmp);
    const s2 = loadFailClosedAttestationSecret(tmp);
    assert.equal(s1, s2);
    assert.ok(s1.length >= 64, "Generated random key must be at least 32 bytes hex");
    const fields = {
      run_id: "RUN-UNIT-1",
      task_id: "SPCN-UNIT-1",
      task_revision: 1,
      check_name: "typecheck_pass",
      command: "tsc --noEmit",
      exit_code: 0,
      passed: true,
      artifact_sha256: "d".repeat(64),
      raw_output_hash: crypto.createHash("sha256").update("ok").digest("hex"),
    };
    const sig1 = computeMachineCheckAttestation(tmp, fields);
    const sig2 = computeMachineCheckAttestation(tmp, fields);
    assert.equal(sig1, sig2);
    assert.match(sig1, /^hmac-sha256:[a-f0-9]{64}:[a-f0-9]{64}$/);
  } finally {
    if (prevEnv !== undefined) process.env.NEXTAI_RUNTIME_ATTESTATION_KEY = prevEnv;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("unit-3: fail-closed attestation throws ATTESTATION_KEY_UNAVAILABLE when key file is corrupted/unreadable", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-unit-failclosed-"));
  const prevEnv = process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
  delete process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
  try {
    const keyPath = path.join(tmp, "00-BAO-CAO-CHU-TICH", "RUNTIME_ATTESTATION.key");
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    fs.writeFileSync(keyPath, "too-short", "utf-8");
    assert.throws(
      () => loadFailClosedAttestationSecret(tmp),
      (err) => err?.code === "ATTESTATION_KEY_UNAVAILABLE"
    );
  } finally {
    if (prevEnv !== undefined) process.env.NEXTAI_RUNTIME_ATTESTATION_KEY = prevEnv;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
