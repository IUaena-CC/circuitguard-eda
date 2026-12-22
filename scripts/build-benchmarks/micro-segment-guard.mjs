import fs from 'node:fs';

/**
 * Strictly scoped benchmark-fixture policy proven ONLY for Case-02 (`02_typec_i2c_power_track`)
 * on JLCEDA Pro / EasyEDA Pro 4.1.123, where autorouting emitted a 0.01 mil dead-end micro-stub
 * (`I2C_SDA`, layer 1) strictly inside U2.5's OVAL pad (`23.2 x 70.9 mil`) that native APIs
 * (`getAll` / `getAllPrimitiveId` / `get`) drop while disk `.epcb2` retains it.
 *
 * Benchmark-generator ONLY — never imported into `src/` or applied to user projects.
 */
export const CASE02_VERIFIED_PAD_MICRO_SEGMENT_POLICY = Object.freeze({
  caseSlug: 'case02',
  allowedEditorVersionBase: '4.1.123',
  allowedNets: Object.freeze(['I2C_SDA']),
  allowedPads: Object.freeze([Object.freeze({ designator: 'U2', padNumber: '5' })]),
  allowedPadShapes: Object.freeze(['OVAL']),
  maxLengthMil: 0.1,
  maxPrunedCount: 1,
  maxTotalAbsentLines: 1,
  safeMarginMil: 2.0,
  endpointTolMil: 0.001,
  bridgeCheckTolMil: 0.05,
});

/**
 * Only allow the live-verified editor version (`4.1.123`, optionally with an explicit numeric
 * build/revision or semver build suffix like `4.1.123.0` or `4.1.123+build`).
 * Rejects missing, unknown, or different versions (e.g. `4.1.122`, `4.1.124`, `4.1.1230`).
 */
export function isVerifiedEditorVersion(editorVersion, allowedBase = '4.1.123') {
  if (typeof editorVersion !== 'string' || typeof allowedBase !== 'string') return false;
  const trimmed = editorVersion.trim();
  const base = allowedBase.trim();
  if (!trimmed || !base) return false;
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${escaped}(?:\\.\\d+)?(?:[-+][0-9A-Za-z._-]+)?$`);
  return re.test(trimmed);
}

function isCopperLayerId(layerId) {
  return layerId === 1 || layerId === 2 || (layerId >= 15 && layerId <= 44);
}

function isPadLayerCompatible(padLayerId, trackLayerId) {
  if (!Number.isFinite(padLayerId) || !Number.isFinite(trackLayerId)) return false;
  // Layer 11 (multi-layer through-hole pad) connects to all copper layers.
  return padLayerId === trackLayerId || padLayerId === 11;
}

function toPadLocalCoords(x, y, pad) {
  const dx = x - pad.x;
  const dy = y - pad.y;
  const rotDeg = Number.isFinite(pad.rotation) ? pad.rotation : 0;
  const norm = (((Math.round(rotDeg * 10000) / 10000) % 360) + 360) % 360;
  let cos;
  let sin;
  if (norm === 0) {
    cos = 1;
    sin = 0;
  } else if (norm === 90) {
    cos = 0;
    sin = 1;
  } else if (norm === 180) {
    cos = -1;
    sin = 0;
  } else if (norm === 270) {
    cos = 0;
    sin = -1;
  } else {
    const rad = (norm * Math.PI) / 180;
    cos = Math.cos(rad);
    sin = Math.sin(rad);
  }
  // Inverse rotation by -rotDeg from board frame into pad-local frame.
  return {
    lx: dx * cos + dy * sin,
    ly: -dx * sin + dy * cos,
  };
}

/**
 * Exact rotated-local convex inward-offset (`P ⊖ B(inwardMarginMil)`) containment test.
 * Only supports convex shapes with exact analytic Minkowski erosion (`OVAL` primary verified
 * shape, plus `RECT` and `CIRCLE`/`ROUND`). Non-circular `ELLIPSE` (whose shrunk semi-axes are
 * an unsafe approximation that can protrude past the true boundary), `POLYGON`, and unknown
 * shapes always fail closed (`false`).
 */
export function isPointInPadSafeInterior(x, y, pad, inwardMarginMil = 2.0, allowedShapes = null) {
  if (!pad || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (!Number.isFinite(pad.x) || !Number.isFinite(pad.y)) return false;
  if (!Number.isFinite(inwardMarginMil) || inwardMarginMil <= 0) return false;
  if (!Array.isArray(pad.padShape) || pad.padShape.length < 2) return false;

  const shape = String(pad.padShape[0] ?? '').toUpperCase();
  if (Array.isArray(allowedShapes) && !allowedShapes.includes(shape)) {
    return false;
  }
  const dim1 = Number(pad.padShape[1]);
  const dim2 = pad.padShape.length >= 3 ? Number(pad.padShape[2]) : dim1;
  if (!Number.isFinite(dim1) || dim1 <= 0) return false;
  if (!Number.isFinite(dim2) || dim2 <= 0) return false;

  const { lx, ly } = toPadLocalCoords(x, y, pad);
  const rx = dim1 / 2;
  const ry = dim2 / 2;

  if (shape === 'OVAL') {
    // Exact Minkowski erosion of stadium (Spine ⊕ B(r)) by inwardMarginMil is Spine ⊕ B(r - inwardMarginMil).
    const r = Math.min(rx, ry);
    if (r <= inwardMarginMil) return false;
    const allowedR = r - inwardMarginMil;
    if (rx <= ry) {
      const spineHalf = ry - rx;
      const clampedDy = Math.max(0, Math.abs(ly) - spineHalf);
      return Math.hypot(lx, clampedDy) <= allowedR;
    }
    const spineHalf = rx - ry;
    const clampedDx = Math.max(0, Math.abs(lx) - spineHalf);
    return Math.hypot(clampedDx, ly) <= allowedR;
  }

  if (shape === 'RECT') {
    if (rx <= inwardMarginMil || ry <= inwardMarginMil) return false;
    return Math.abs(lx) <= rx - inwardMarginMil && Math.abs(ly) <= ry - inwardMarginMil;
  }

  if (shape === 'CIRCLE' || shape === 'ROUND') {
    if (pad.padShape.length >= 3 && Math.abs(dim1 - dim2) > 1e-6) return false;
    const r = dim1 / 2;
    if (r <= inwardMarginMil) return false;
    return Math.hypot(lx, ly) <= r - inwardMarginMil;
  }

  // Non-circular ELLIPSE (no exact elliptical inward offset), POLYGON, or unknown shape: fail closed.
  return false;
}

function parseActiveCopperLines(pcbText) {
  const eol = pcbText.includes('\r\n') ? '\r\n' : '\n';
  const rawLines = pcbText.split(/\r?\n/);
  const copperLines = [];

  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex++) {
    const raw = rawLines[lineIndex];
    if (!raw || !raw.includes('||')) continue;
    const sep = raw.indexOf('||');
    let header;
    let body;
    try {
      header = JSON.parse(raw.slice(0, sep));
      if (header?.type !== 'LINE' || header.delete) continue;
      const payloadStr = raw.slice(sep + 2).replace(/\|$/, '').trim();
      if (!payloadStr) continue;
      body = JSON.parse(payloadStr);
    } catch {
      continue;
    }

    const id = typeof header.id === 'string' ? header.id.trim() : '';
    const layerId = Number(body?.layerId);
    if (!id || !isCopperLayerId(layerId)) continue;

    const startX = Number(body.startX);
    const startY = Number(body.startY);
    const endX = Number(body.endX);
    const endY = Number(body.endY);
    const width = Number(body.width);
    const netName = String(body.netName ?? '').trim();
    const locked = Boolean(body.locked);
    const validGeometry =
      [startX, startY, endX, endY, width].every(Number.isFinite) && width > 0;
    const lengthMil = validGeometry ? Math.hypot(endX - startX, endY - startY) : Number.NaN;

    copperLines.push({
      lineIndex,
      id,
      netName,
      layerId,
      startX,
      startY,
      endX,
      endY,
      width,
      locked,
      validGeometry,
      lengthMil,
    });
  }

  return { eol, rawLines, copperLines };
}

function normalizeIdSet(values) {
  if (!Array.isArray(values)) return null;
  const set = new Set();
  for (const v of values) {
    if (typeof v !== 'string' || !v.trim()) return null;
    set.add(v.trim());
  }
  return set;
}

function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const x of a) {
    if (!b.has(x)) return false;
  }
  return true;
}

/**
 * Pure, fail-closed analysis of whether a Case-02 `.epcb2` contains a proven redundant
 * native-absent pad-contained dead-end micro-stub eligible for removal.
 */
export function analyzeCase02PadMicroSegments({
  caseSlug,
  pcbText,
  nativeSnapshot,
  policy = CASE02_VERIFIED_PAD_MICRO_SEGMENT_POLICY,
}) {
  const reject = (reason, extra = {}) => ({
    eligible: [],
    prunedIds: [],
    skipped: [],
    reason,
    ...extra,
  });

  if (!policy || caseSlug !== 'case02' || policy.caseSlug !== 'case02') {
    return reject('unsupported_case_slug');
  }
  if (typeof pcbText !== 'string' || !pcbText) {
    return reject('empty_pcb_text');
  }
  if (!nativeSnapshot || typeof nativeSnapshot !== 'object') {
    return reject('missing_native_snapshot');
  }
  if (!isVerifiedEditorVersion(nativeSnapshot.editorVersion, policy.allowedEditorVersionBase ?? '4.1.123')) {
    return reject('unsupported_editor_version', {
      editorVersion: nativeSnapshot.editorVersion ?? null,
    });
  }
  if (nativeSnapshot.drcPassed !== true || nativeSnapshot.ratlineTotal !== 0) {
    return reject('generator_drc_or_ratlines_not_clean');
  }

  const getAllIds = normalizeIdSet(nativeSnapshot.nativeLineGetAllIds);
  const getAllPrimitiveIds = normalizeIdSet(nativeSnapshot.nativeLineGetAllPrimitiveIds);
  if (!getAllIds || !getAllPrimitiveIds || getAllIds.size === 0 || getAllPrimitiveIds.size === 0) {
    return reject('missing_native_line_id_lists');
  }
  if (!setsEqual(getAllIds, getAllPrimitiveIds)) {
    return reject('inconsistent_native_line_id_lists');
  }
  if (!Array.isArray(nativeSnapshot.nativePads) || nativeSnapshot.nativePads.length === 0) {
    return reject('missing_native_pads');
  }

  const probeById = new Map();
  if (Array.isArray(nativeSnapshot.nativeGetProbes)) {
    for (const p of nativeSnapshot.nativeGetProbes) {
      if (p && typeof p.primitiveId === 'string') {
        probeById.set(p.primitiveId.trim(), p);
      }
    }
  }

  const { copperLines } = parseActiveCopperLines(pcbText);
  const absentLines = copperLines.filter(
    (l) => !getAllIds.has(l.id) && !getAllPrimitiveIds.has(l.id),
  );
  if (absentLines.length === 0) {
    return reject('no_absent_copper_lines');
  }
  if (absentLines.length > policy.maxTotalAbsentLines) {
    return reject('too_many_absent_lines', {
      skipped: absentLines.map((l) => ({ id: l.id, reason: 'exceeds_max_total_absent_lines' })),
    });
  }

  const allowedNets = new Set(policy.allowedNets);
  const allowedPadKeys = new Set(
    policy.allowedPads.map((p) => `${p.designator}.${p.padNumber}`),
  );

  // Active traces confirmed present in BOTH native lists.
  const activeNativeLines = copperLines.filter(
    (l) => getAllIds.has(l.id) && getAllPrimitiveIds.has(l.id) && l.validGeometry,
  );

  const eligible = [];
  const skipped = [];

  for (const cand of absentLines) {
    if (!cand.validGeometry) {
      skipped.push({ id: cand.id, reason: 'invalid_geometry' });
      continue;
    }
    if (cand.locked) {
      skipped.push({ id: cand.id, reason: 'locked_primitive' });
      continue;
    }
    if (!allowedNets.has(cand.netName)) {
      skipped.push({ id: cand.id, net: cand.netName, reason: 'net_not_allowlisted' });
      continue;
    }
    if (!(cand.lengthMil <= policy.maxLengthMil)) {
      skipped.push({
        id: cand.id,
        net: cand.netName,
        lengthMil: cand.lengthMil,
        reason: 'exceeds_max_length_mil',
      });
      continue;
    }

    const getProbe = probeById.get(cand.id);
    if (getProbe && (getProbe.getReturned === true || Boolean(getProbe.error))) {
      skipped.push({ id: cand.id, reason: 'native_get_probe_not_absent' });
      continue;
    }

    // Find the unique allowlisted target pad matching net, copper layer, and exact verified pad shape
    // where BOTH endpoints lie inside the convex inward-offset `P ⊖ B(width/2 + safeMarginMil)`,
    // guaranteeing the entire track body + round endcaps stay strictly inside the pad with >= safeMarginMil clearance.
    const allowedPadShapes = Array.isArray(policy.allowedPadShapes) ? policy.allowedPadShapes : ['OVAL'];
    const candInwardMarginMil = cand.width / 2 + policy.safeMarginMil;
    const matchingPads = nativeSnapshot.nativePads.filter((pad) => {
      if (!pad || typeof pad.designator !== 'string' || typeof pad.padNumber !== 'string') {
        return false;
      }
      const key = `${pad.designator}.${pad.padNumber}`;
      if (!allowedPadKeys.has(key)) return false;
      if (String(pad.net ?? '').trim() !== cand.netName) return false;
      if (!isPadLayerCompatible(Number(pad.layerId), cand.layerId)) return false;
      return (
        isPointInPadSafeInterior(cand.startX, cand.startY, pad, candInwardMarginMil, allowedPadShapes) &&
        isPointInPadSafeInterior(cand.endX, cand.endY, pad, candInwardMarginMil, allowedPadShapes)
      );
    });

    if (matchingPads.length !== 1) {
      skipped.push({
        id: cand.id,
        net: cand.netName,
        reason: matchingPads.length === 0 ? 'endpoints_not_in_allowed_pad_safe_zone' : 'ambiguous_pad_match',
      });
      continue;
    }
    const targetPad = matchingPads[0];

    // Inspect all active native-present same-net same-layer traces > maxLengthMil near candidate endpoints.
    const sameNetLayerActive = activeNativeLines.filter(
      (t) =>
        t.id !== cand.id &&
        t.netName === cand.netName &&
        t.layerId === cand.layerId &&
        t.lengthMil > policy.maxLengthMil,
    );

    const startDirect = [];
    const endDirect = [];
    const nearTraceEndpoints = [];

    for (const tr of sameNetLayerActive) {
      const pts = [
        { x: tr.startX, y: tr.startY, end: 'start' },
        { x: tr.endX, y: tr.endY, end: 'end' },
      ];
      for (const pt of pts) {
        const dStart = Math.hypot(pt.x - cand.startX, pt.y - cand.startY);
        const dEnd = Math.hypot(pt.x - cand.endX, pt.y - cand.endY);
        if (cand.lengthMil === 0) {
          if (dStart <= policy.endpointTolMil) startDirect.push({ traceId: tr.id, ...pt });
        } else {
          if (dStart <= policy.endpointTolMil && dStart < dEnd) {
            startDirect.push({ traceId: tr.id, ...pt });
          } else if (dEnd <= policy.endpointTolMil && dEnd < dStart) {
            endDirect.push({ traceId: tr.id, ...pt });
          } else if (dStart <= policy.endpointTolMil && dEnd <= policy.endpointTolMil) {
            // Equidistant to both endpoints of a non-zero micro-segment -> treat as ambiguous bridge (fail closed).
            startDirect.push({ traceId: tr.id, ...pt });
            endDirect.push({ traceId: tr.id, ...pt });
          }
        }
        if (dStart <= policy.bridgeCheckTolMil || dEnd <= policy.bridgeCheckTolMil) {
          nearTraceEndpoints.push({ traceId: tr.id, width: tr.width, ...pt });
        }
      }
    }

    // Must be attached to >= 1 active trace at ONE endpoint, and free (dead-end stub) at the other.
    const startAttached = startDirect.length > 0;
    const endAttached = endDirect.length > 0;
    if (!startAttached && !endAttached) {
      skipped.push({ id: cand.id, reason: 'no_connected_active_same_net_copper' });
      continue;
    }
    if (startAttached && endAttached) {
      skipped.push({ id: cand.id, reason: 'bridges_active_traces_not_dead_end_stub' });
      continue;
    }

    // Every touching/nearby active trace endpoint (including its own width/2 cap + safeMarginMil)
    // must ALSO land strictly inside the same target pad safe zone.
    const allNearInsideSamePad = nearTraceEndpoints.every((pt) =>
      isPointInPadSafeInterior(pt.x, pt.y, targetPad, pt.width / 2 + policy.safeMarginMil, allowedPadShapes),
    );
    if (!allNearInsideSamePad) {
      skipped.push({ id: cand.id, reason: 'attached_copper_outside_target_pad_safe_zone' });
      continue;
    }

    const attachedIds = [...new Set((startAttached ? startDirect : endDirect).map((x) => x.traceId))];
    eligible.push({
      id: cand.id,
      lineIndex: cand.lineIndex,
      net: cand.netName,
      layerId: cand.layerId,
      widthMil: cand.width,
      requiredInwardMarginMil: candInwardMarginMil,
      lengthMil: Math.round(cand.lengthMil * 1_000_000) / 1_000_000,
      pad: `${targetPad.designator}.${targetPad.padNumber}`,
      attachedActiveTraceIds: attachedIds,
    });
  }

  // Fail closed if any absent line could not be proven safe or count exceeds maxPrunedCount.
  if (skipped.length > 0 || eligible.length === 0 || eligible.length > policy.maxPrunedCount) {
    return reject('not_all_absent_lines_proven_safe', { skipped });
  }

  return {
    eligible,
    prunedIds: eligible.map((e) => e.id),
    skipped: [],
    reason: 'proven_case02_pad_micro_stub',
  };
}

/**
 * Remove ONLY verified Case-02 native-absent pad-contained micro-stub line(s) from a generated
 * `.epcb2` file, preserving exact original bytes and line endings for all other records.
 */
export function pruneVerifiedCase02PadMicroSegments(
  pcbFilePath,
  { caseSlug, nativeSnapshot, policy = CASE02_VERIFIED_PAD_MICRO_SEGMENT_POLICY },
) {
  const input = fs.readFileSync(pcbFilePath, 'utf8');
  const analysis = analyzeCase02PadMicroSegments({
    caseSlug,
    pcbText: input,
    nativeSnapshot,
    policy,
  });

  if (analysis.eligible.length === 0) {
    return {
      applied: false,
      ...analysis,
    };
  }

  const eol = input.includes('\r\n') ? '\r\n' : '\n';
  const dropLineIndices = new Set(analysis.eligible.map((e) => e.lineIndex));
  const lines = input.split(/\r?\n/);
  const output = lines.filter((_, idx) => !dropLineIndices.has(idx)).join(eol);

  if (output !== input) {
    fs.writeFileSync(pcbFilePath, output, 'utf8');
  }

  return {
    applied: output !== input,
    ...analysis,
  };
}
