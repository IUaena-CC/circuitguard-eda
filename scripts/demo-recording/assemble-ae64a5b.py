#!/usr/bin/env python3
"""
CircuitGuard 0.2.5 (ae64a5b) — Real-Footage 1.0x Assembler, ASS Hardsub Burner & Media Verifier

Combines the verified judge-improved assembly discipline (`tmp/judge-final-d6218f0/final-video/assemble-improved.py`)
with ae64a5b fresh-recording guards:
  1. Strictly 1.0x real-time (`speedFactor == 1.0`), silent (`audioMode == "none"`), zero pseudo-animations.
  2. Refuses any raw clip whose SHA-256 matches archived 93d9f89 video sources (blocks old footage reuse).
  3. Frame-exact trimming (`trim=start:end,setpts=PTS-STARTPTS,fps=20:round=near`), static 16:9 `fixedCrop`,
     and static `privacyRedactBoxes` applied BEFORE crop/scale.
  4. Exact `omittedWaitBeforeSeconds` audit: checks that same-source gaps match `(start - prev_end)` to 0.01s
     AND that the clip's first subtitle discloses the omitted wait seconds.
  5. Crisp ASS hardsub burning (`PlayResX: 1920`, `PlayResY: 1080`, Microsoft YaHei 32pt, subtle `#10141A` box)
     executed inside `cwd=tmp_dir` (`-vf ass=subs.ass`) with `-map_metadata -1`, plus UTF-8 `.srt`.
  6. Full post-encode decode verification + `blackdetect` + luma sampling + local path/username leak scan.

Usage:
  python scripts/demo-recording/assemble-ae64a5b.py --plan tmp/record-ae64a5b/final/timeline.json --out-dir tmp/record-ae64a5b/reassembled
  python scripts/demo-recording/assemble-ae64a5b.py --plan scripts/demo-recording/timeline-ae64a5b.json --dry-run-plan
  python scripts/demo-recording/assemble-ae64a5b.py --verify-only tmp/record-ae64a5b/final/CircuitGuard-0.2.5.mp4
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import imageio_ffmpeg
import numpy as np


# Archived 93d9f89 raw & final SHA-256 hashes from docs/reports/demo-025-media.json — MUST NOT be reused.
LEGACY_93D9F89_SHA256 = {
    "3ec137682ac6a8274c02039e0d4661d3bf581b747c384f1120b7844a41028f49",
    "5e1673d10a4f1841ed6ff346799c2461b1f7cf28c590f950b9b7b14ec3038a40",
    "9c8f2c495d5a2b2124d5293024058c53d4961c9ef9316af0e53d3ff6192533f8",
    "b07633c911d5791235fcc59c52cc2c21a376efd4f6bb813da41d872233e756a4",
    "f42479bd5671cc9977ac4cf5dafa717fcc75fb1d64e9a55b315701396aef4fb2",
    "e8926a5ad9febbe3e3337628900d77af852a8cbd92714cf0c7729315279f8409",
    "2dd31b61793d1908b30e3c3743ca4f51099738785e505f123a51a5b2ee46f149",
}

GENERIC_USERNAMES = {
    "user", "users", "admin", "administrator", "root", "runner",
    "default", "guest", "system", "public",
}
WINDOWS_DRIVE_RE = re.compile(r"(?<![A-Za-z0-9_])[A-Za-z]:[\\/][^\s\"'<>|]+")
UNC_PATH_RE = re.compile(r"\\\\[A-Za-z0-9._$-]+\\[^\s\"'<>|]+")
UNIX_HOME_RE = re.compile("(?:/" + "Users" + "/|/" + "home" + "/)[^\\s/\"'<>|]+")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def fmt_srt_time(seconds: float) -> str:
    ms_total = max(0, int(round(seconds * 1000)))
    h, rem = divmod(ms_total, 3_600_000)
    m, rem = divmod(rem, 60_000)
    s, ms = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def fmt_ass_time(seconds: float) -> str:
    cs_total = max(0, int(round(seconds * 100)))
    h, rem = divmod(cs_total, 360_000)
    m, rem = divmod(rem, 6_000)
    s, cs = divmod(rem, 100)
    return f"{h:d}:{m:02d}:{s:02d}.{cs:02d}"


def fmt_precise_time(seconds: float) -> str:
    return fmt_srt_time(seconds).replace(",", ".")


def fmt_mmss(seconds: float) -> str:
    sec_round = max(0, int(round(seconds)))
    m, s = divmod(sec_round, 60)
    return f"{m:02d}:{s:02d}"


def escape_ass_text(text: str) -> str:
    return text.replace("\\", r"\\").replace("{", "(").replace("}", ")").replace("\n", r"\N")


def write_ass(subtitles: list[dict], path: Path, width: int, height: int, style_cfg: dict | None = None) -> None:
    cfg = style_cfg or {}
    font_name = str(cfg.get("fontName", "Microsoft YaHei"))
    font_size = int(cfg.get("fontSize", 30))
    outline = int(cfg.get("outline", 6))
    margin_v = int(cfg.get("marginV", 16))
    margin_l = int(cfg.get("marginL", 48))
    margin_r = int(cfg.get("marginR", 48))
    header = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {width}",
        f"PlayResY: {height}",
        "WrapStyle: 0",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        f"Style: Default,{font_name},{font_size},&H00FFFFFF,&H00FFFFFF,&H2C1A1410,&H2C1A1410,0,0,0,0,100,100,0,0,3,{outline},0,2,{margin_l},{margin_r},{margin_v},1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    events = [
        f"Dialogue: 0,{fmt_ass_time(s['timelineStartSeconds'])},{fmt_ass_time(max(s['timelineEndSeconds'], s['timelineStartSeconds'] + 0.05))},Default,,0,0,0,,{escape_ass_text(s['text'])}"
        for s in subtitles
    ]
    path.write_text("\n".join([*header, *events]) + "\n", encoding="utf-8-sig", newline="\n")


def collect_sensitive_usernames() -> list[str]:
    cands = {os.environ.get(k, "").strip() for k in ("USERNAME", "USER", "LOGNAME")} | {Path.home().name.strip()}
    return [n for n in sorted(cands) if len(n) >= 2 and n.lower() not in GENERIC_USERNAMES]


def scan_path_leaks(text: str, target_name: str) -> list[dict]:
    findings = []
    if WINDOWS_DRIVE_RE.search(text):
        findings.append({"target": target_name, "type": "windows_drive_path"})
    if UNC_PATH_RE.search(text):
        findings.append({"target": target_name, "type": "unc_path"})
    if UNIX_HOME_RE.search(text):
        findings.append({"target": target_name, "type": "unix_home_path"})
    low = text.lower()
    for uname in collect_sensitive_usernames():
        if uname.lower() in low:
            findings.append({"target": target_name, "type": "local_username"})
            break
    return findings


def probe_video_ffmpeg(ffmpeg_exe: str, path: Path) -> dict:
    if not path.is_file():
        raise FileNotFoundError(f"Video file not found: {path}")
    info = subprocess.run(
        [ffmpeg_exe, "-hide_banner", "-i", path.name],
        cwd=str(path.parent),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    text = info.stderr or ""
    dim_m = re.search(r"Video:\s*([a-zA-Z0-9_]+).*?,\s*([a-zA-Z0-9_]+)(?:\([^)]*\))?.*?,\s*(\d{2,5})x(\d{2,5})\b", text)
    fps_m = re.search(r"(\d+(?:\.\d+)?)\s*(?:fps|tbr)\b", text)
    dur_m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", text)
    has_audio = bool(re.search(r"Stream #\d+:\d+.*Audio:", text))

    dec = subprocess.run(
        [ffmpeg_exe, "-hide_banner", "-v", "error", "-progress", "pipe:1", "-i", path.name, "-map", "0:v:0", "-f", "null", "-"],
        cwd=str(path.parent),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if dec.returncode != 0 or (dec.stderr and dec.stderr.strip()):
        raise RuntimeError(f"Decode failed for {path.name} (rc={dec.returncode}):\n{dec.stderr[-1000:]}")

    kv: dict[str, str] = {}
    for line in (dec.stdout or "").splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            kv[k.strip()] = v.strip()

    codec = dim_m.group(1) if dim_m else "unknown"
    pix_fmt = dim_m.group(2) if dim_m else "unknown"
    width = int(dim_m.group(3)) if dim_m else 0
    height = int(dim_m.group(4)) if dim_m else 0
    fps = float(fps_m.group(1)) if fps_m else 20.0
    decoded_frames = int(kv.get("frame", "0") or "0")
    out_time_us = kv.get("out_time_us", "")
    decoded_dur = (
        int(out_time_us) / 1_000_000.0
        if out_time_us.isdigit() and int(out_time_us) > 0
        else (decoded_frames / fps if fps > 0 else 0.0)
    )
    container_dur = (
        int(dur_m.group(1)) * 3600 + int(dur_m.group(2)) * 60 + float(dur_m.group(3))
        if dur_m
        else decoded_dur
    )
    return {
        "width": width,
        "height": height,
        "fps": round(fps, 3),
        "codec": codec,
        "pixFmt": pix_fmt,
        "hasAudio": has_audio,
        "containerDurationSeconds": round(container_dur, 3),
        "decodedDurationSeconds": round(decoded_dur, 3),
        "decodedFrames": decoded_frames,
        "decodeVerified": decoded_frames > 0,
    }


def verify_black_screens(
    ffmpeg_exe: str,
    video_path: Path,
    duration_sec: float,
    cut_points: list[float] | None = None,
) -> dict:
    bd = subprocess.run(
        [
            ffmpeg_exe,
            "-hide_banner",
            "-i",
            video_path.name,
            "-vf",
            "blackdetect=d=1.0:pix_th=0.05:pic_th=0.98",
            "-an",
            "-f",
            "null",
            "-",
        ],
        cwd=str(video_path.parent),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    intervals = [
        {
            "startSeconds": float(m.group(1)),
            "endSeconds": float(m.group(2)),
            "durationSeconds": float(m.group(3)),
        }
        for m in re.finditer(r"black_start:([0-9.]+)\s+black_end:([0-9.]+)\s+black_duration:([0-9.]+)", bd.stderr)
    ]

    ts_set = {0.25}
    if duration_sec > 1.0:
        step = max(duration_sec / 24.0, 1.0)
        t = step
        while t < duration_sec - 0.3:
            ts_set.add(round(t, 3))
            t += step
        ts_set.add(round(max(0.25, duration_sec - 0.25), 3))
    for cp in cut_points or []:
        if cp > 0.3:
            ts_set.add(round(cp - 0.25, 3))
        if cp + 0.25 < duration_sec:
            ts_set.add(round(cp + 0.25, 3))

    samples = []
    black_count = 0
    for ts in sorted(ts_set):
        raw = subprocess.run(
            [
                ffmpeg_exe,
                "-hide_banner",
                "-v",
                "error",
                "-ss",
                f"{ts:.3f}",
                "-i",
                video_path.name,
                "-frames:v",
                "1",
                "-vf",
                "scale=160:90,format=gray",
                "-f",
                "rawvideo",
                "-",
            ],
            cwd=str(video_path.parent),
            capture_output=True,
            check=False,
        )
        if raw.returncode == 0 and len(raw.stdout) >= 160 * 90:
            arr = np.frombuffer(raw.stdout[: 160 * 90], dtype=np.uint8)
            mean_l = float(arr.mean())
            p95 = int(np.percentile(arr, 95))
            p99 = int(np.percentile(arr, 99))
            mx = int(arr.max())
            non_black = float((arr >= 16).mean())
            is_black = non_black < 0.005 and mean_l < 4.0 and p99 < 16
            if is_black:
                black_count += 1
            samples.append(
                {
                    "timestampSeconds": ts,
                    "timestampDisplay": fmt_precise_time(ts),
                    "meanLuma": round(mean_l, 2),
                    "p95Luma": p95,
                    "p99Luma": p99,
                    "maxLuma": mx,
                    "nonBlackRatio": round(non_black, 4),
                    "isBlack": is_black,
                }
            )

    return {
        "passed": len(intervals) == 0 and black_count == 0,
        "maxAllowedBlackIntervalSeconds": 1.0,
        "pixelLumaThreshold": 0.05,
        "pictureBlackRatioThreshold": 0.98,
        "blackDetectIntervals": intervals,
        "sampleCount": len(samples),
        "blackSampleCount": black_count,
        "samples": samples,
    }


def validate_plan_structure(plan: dict) -> list[str]:
    errors: list[str] = []
    if plan.get("realTimeOnly") is not True:
        errors.append("plan.realTimeOnly must be true")
    if float(plan.get("speedFactor", 1.0)) != 1.0:
        errors.append("plan.speedFactor must be 1.0 (no speed-up/slow-down allowed)")
    if plan.get("audioMode") != "none":
        errors.append("plan.audioMode must be 'none' (no synthetic narration)")
    if plan.get("pseudoAnimations") is not False:
        errors.append("plan.pseudoAnimations must be false")
    if plan.get("synthesizedNarration") is not False:
        errors.append("plan.synthesizedNarration must be false")

    clips = plan.get("clips")
    if not isinstance(clips, list) or not clips:
        errors.append("plan.clips must be a non-empty array")
        return errors

    seen_ids: set[str] = set()
    for idx, clip in enumerate(clips):
        cid = clip.get("id", f"clip-{idx}")
        if cid in seen_ids:
            errors.append(f"Duplicate clip id: {cid}")
        seen_ids.add(cid)
        if not clip.get("sourceFile"):
            errors.append(f"clip[{idx}] ({cid}) missing sourceFile")
        s = float(clip.get("sourceStartSeconds", 0.0))
        e = clip.get("sourceEndSeconds")
        if s < 0:
            errors.append(f"clip[{idx}] ({cid}) sourceStartSeconds < 0")
        if e is not None and float(e) <= s:
            errors.append(f"clip[{idx}] ({cid}) sourceEndSeconds ({e}) must be > sourceStartSeconds ({s})")

        omitted = float(clip.get("omittedWaitBeforeSeconds", 0.0))
        if omitted > 0 and idx > 0:
            prev = clips[idx - 1]
            if prev.get("sourceFile") == clip.get("sourceFile") and prev.get("sourceEndSeconds") is not None:
                actual_gap = round(s - float(prev["sourceEndSeconds"]), 3)
                if abs(actual_gap - omitted) > 0.02:
                    errors.append(
                        f"clip[{idx}] ({cid}) omittedWaitBeforeSeconds={omitted}s != actual gap {actual_gap}s"
                    )

        subs = clip.get("subtitles", [])
        if not isinstance(subs, list):
            errors.append(f"clip[{idx}] ({cid}) subtitles must be an array")
            continue
        if omitted > 0:
            expected_n = int(round(omitted))
            if not subs:
                errors.append(f"clip[{idx}] ({cid}) has omittedWaitBeforeSeconds={omitted} but no disclosure subtitle")
            else:
                first_txt = str(subs[0].get("text", ""))
                if not any(k in first_txt for k in ("省略", "剪去", "等待")) or (
                    f"{expected_n} 秒" not in first_txt and f"{expected_n}秒" not in first_txt
                ):
                    errors.append(
                        f"clip[{idx}] ({cid}) first subtitle must disclose exact omitted wait '{expected_n} 秒': {first_txt!r}"
                    )
        prev_end = -1.0
        for si, sub in enumerate(subs):
            rs = float(sub.get("relativeStartSeconds", 0.0))
            re_ = float(sub.get("relativeEndSeconds", 0.0))
            txt = str(sub.get("text", "")).strip()
            if not txt:
                errors.append(f"clip[{idx}] ({cid}) subtitle[{si}] empty text")
            if re_ <= rs:
                errors.append(f"clip[{idx}] ({cid}) subtitle[{si}] end ({re_}) <= start ({rs})")
            if rs < prev_end - 1e-6:
                errors.append(f"clip[{idx}] ({cid}) subtitle[{si}] overlaps previous subtitle ({rs} < {prev_end})")
            prev_end = re_
    return errors


def assemble(plan_path: Path, out_dir: Path, dry_run_plan: bool = False) -> int:
    plan = json.loads(plan_path.read_text(encoding="utf-8-sig"))
    errors = validate_plan_structure(plan)
    if errors:
        print("[assemble] Plan validation FAILED:", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1

    if dry_run_plan:
        print(f"[assemble] DRY-RUN PLAN OK: {len(plan['clips'])} clips, all truthfulness & subtitle rules valid.")
        return 0

    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    raw_dir = Path(plan.get("rawDir", plan_path.parent / "raw"))
    if not raw_dir.is_absolute():
        raw_dir = (plan_path.parent / raw_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    width = int(plan.get("width", 1920))
    height = int(plan.get("height", 1080))
    fps = float(plan.get("fps", 20.0))
    crf = int(plan.get("crf", 18))
    preset = str(plan.get("preset", "veryfast"))
    timescale = max(1000, int(round(fps * 1000)))
    out_name = str(plan.get("outputFileName", "CircuitGuard-0.2.5.mp4"))
    out_mp4 = out_dir / out_name
    out_srt = out_mp4.with_suffix(".srt")
    out_manifest = out_dir / str(plan.get("manifestFileName", "demo-025-ae64a5b-media.json"))

    # Probe unique sources & block legacy 93d9f89 footage reuse
    source_cache: dict[str, dict] = {}
    for clip in plan["clips"]:
        src_name = clip["sourceFile"]
        if src_name in source_cache:
            continue
        src_path = (raw_dir / src_name).resolve()
        if not src_path.is_file():
            raise FileNotFoundError(f"Missing raw recording: {src_path}")
        src_sha = sha256_file(src_path)
        if src_sha in LEGACY_93D9F89_SHA256:
            raise RuntimeError(
                f"REFUSED: {src_name} matches archived 93d9f89 footage SHA-256 ({src_sha}). "
                "Old video footage must NOT be reused for ae64a5b fresh recording."
            )
        probe = probe_video_ffmpeg(ffmpeg_exe, src_path)
        source_cache[src_name] = {
            "path": src_path,
            "bytes": src_path.stat().st_size,
            "sha256": src_sha,
            "probe": probe,
        }

    tmp_dir = Path(tempfile.mkdtemp(prefix="cg-assemble-"))
    try:
        segment_paths: list[Path] = []
        clips_meta = []
        cut_points_meta = []
        omitted_waits_meta = []
        subtitles_meta = []
        timeline_cursor = 0.0
        sub_idx = 0

        for idx, clip in enumerate(plan["clips"]):
            src_name = clip["sourceFile"]
            src_info = source_cache[src_name]
            src_dur = src_info["probe"]["decodedDurationSeconds"]
            start_s = float(clip.get("sourceStartSeconds", 0.0))
            end_s = float(clip["sourceEndSeconds"]) if clip.get("sourceEndSeconds") is not None else src_dur
            if end_s > src_dur + 0.15:
                raise ValueError(f"clip {clip['id']} sourceEndSeconds={end_s} exceeds source duration {src_dur}")
            end_s = min(end_s, src_dur)
            dur_s = round(end_s - start_s, 3)
            if dur_s <= 0.1:
                raise ValueError(f"clip {clip['id']} trimmed duration too short: {dur_s}s")

            # Frame-exact filter chain: trim -> setpts -> fps -> privacy redact -> static crop -> scale/pad -> setsar -> yuv420p
            vf_parts: list[str] = [
                f"trim=start={start_s:.6f}:end={end_s:.6f}",
                "setpts=PTS-STARTPTS",
                f"fps={fps:.6g}:round=near",
            ]
            for box in clip.get("privacyRedactBoxes", []):
                c_hex = str(box.get("color", "#090B08")).lstrip("#")
                vf_parts.append(
                    f"drawbox=x={int(box['x'])}:y={int(box['y'])}:w={int(box['w'])}:h={int(box['h'])}:color=0x{c_hex}@1.0:t=fill"
                )
            crop = clip.get("fixedCrop")
            if crop:
                vf_parts.append(f"crop={int(crop['w'])}:{int(crop['h'])}:{int(crop['x'])}:{int(crop['y'])}")
                vf_parts.append(f"scale={width}:{height}:flags=lanczos")
            else:
                vf_parts.append(
                    f"scale={width}:{height}:force_original_aspect_ratio=decrease:flags=lanczos,"
                    f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=#101418"
                )
            vf_parts.append("setsar=1")
            vf_parts.append("format=yuv420p")

            seg_path = tmp_dir / f"seg_{idx:03d}_{clip['id']}.mp4"
            subprocess.run(
                [
                    ffmpeg_exe,
                    "-y",
                    "-hide_banner",
                    "-v",
                    "error",
                    "-i",
                    src_info["path"].name,
                    "-vf",
                    ",".join(vf_parts),
                    "-an",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-crf",
                    "10",
                    "-pix_fmt",
                    "yuv420p",
                    "-video_track_timescale",
                    str(timescale),
                    "-map_metadata",
                    "-1",
                    str(seg_path),
                ],
                cwd=str(src_info["path"].parent),
                check=True,
            )
            seg_probe = probe_video_ffmpeg(ffmpeg_exe, seg_path)
            seg_dur = seg_probe["decodedDurationSeconds"]
            segment_paths.append(seg_path)

            if idx > 0:
                prev_clip = plan["clips"][idx - 1]
                omitted_s = float(clip.get("omittedWaitBeforeSeconds", 0.0))
                same_src_trim = prev_clip["sourceFile"] == src_name and omitted_s > 0
                cut_points_meta.append(
                    {
                        "cutIndex": idx - 1,
                        "atSeconds": round(timeline_cursor, 3),
                        "atDisplay": fmt_mmss(timeline_cursor),
                        "atDisplayPrecise": fmt_precise_time(timeline_cursor),
                        "fromClipId": prev_clip["id"],
                        "toClipId": clip["id"],
                        "sameSourceWaitTrim": same_src_trim,
                        **(
                            {
                                "sourceFile": src_name,
                                "omittedWaitSeconds": omitted_s,
                            }
                            if same_src_trim
                            else {}
                        ),
                    }
                )
                if omitted_s > 0:
                    omitted_waits_meta.append(
                        {
                            "index": len(omitted_waits_meta) + 1,
                            "sourceFile": src_name,
                            "sourceSha256": src_info["sha256"],
                            "omittedWaitSeconds": omitted_s,
                            "atOutputTimelineSeconds": round(timeline_cursor, 3),
                            "atOutputTimelineDisplay": fmt_precise_time(timeline_cursor),
                            "disclosureSubtitle": clip["subtitles"][0]["text"],
                        }
                    )

            clip_start_out = round(timeline_cursor, 3)
            clip_end_out = round(timeline_cursor + seg_dur, 3)

            for sub in clip.get("subtitles", []):
                rs = float(sub["relativeStartSeconds"])
                re_ = min(float(sub["relativeEndSeconds"]), max(0.2, seg_dur - 0.05))
                if re_ <= rs:
                    continue
                sub_idx += 1
                ts_start = round(clip_start_out + rs, 3)
                ts_end = round(clip_start_out + re_, 3)
                subtitles_meta.append(
                    {
                        "index": sub_idx,
                        "clipId": clip["id"],
                        "relativeStartSeconds": rs,
                        "relativeEndSeconds": re_,
                        "timelineStartSeconds": ts_start,
                        "timelineEndSeconds": ts_end,
                        "timelineStartDisplay": fmt_precise_time(ts_start),
                        "timelineEndDisplay": fmt_precise_time(ts_end),
                        "text": sub["text"],
                        "evidenceRef": sub.get("evidenceRef", ""),
                    }
                )

            clips_meta.append(
                {
                    "index": idx,
                    "id": clip["id"],
                    "label": clip.get("label", clip["id"]),
                    "sourceFile": src_name,
                    "sourceBytes": src_info["bytes"],
                    "sourceSha256": src_info["sha256"],
                    "sourceProbe": src_info["probe"],
                    "trim": {
                        "sourceStartSeconds": start_s,
                        "sourceEndSeconds": end_s,
                        "omittedWaitBeforeSeconds": float(clip.get("omittedWaitBeforeSeconds", 0.0)),
                    },
                    "fixedCrop": crop,
                    "privacyRedactBoxes": clip.get("privacyRedactBoxes", []),
                    "timeline": {
                        "startSeconds": clip_start_out,
                        "endSeconds": clip_end_out,
                        "durationSeconds": seg_dur,
                        "startDisplay": fmt_mmss(clip_start_out),
                        "endDisplay": fmt_mmss(clip_end_out),
                        "startDisplayPrecise": fmt_precise_time(clip_start_out),
                        "endDisplayPrecise": fmt_precise_time(clip_end_out),
                        "decodedFrames": seg_probe["decodedFrames"],
                    },
                    "subtitleCount": len(clip.get("subtitles", [])),
                }
            )
            timeline_cursor = clip_end_out

        # Write UTF-8 SRT and crisp ASS hardsub script
        srt_lines = []
        for s in subtitles_meta:
            srt_lines.append(str(s["index"]))
            srt_lines.append(f"{fmt_srt_time(s['timelineStartSeconds'])} --> {fmt_srt_time(s['timelineEndSeconds'])}")
            srt_lines.append(s["text"])
            srt_lines.append("")
        srt_text = "\n".join(srt_lines)
        out_srt.write_text(srt_text, encoding="utf-8", newline="\n")
        write_ass(subtitles_meta, tmp_dir / "subs.ass", width, height, plan.get("subtitleStyle"))

        concat_txt = tmp_dir / "concat.txt"
        concat_txt.write_text(
            "\n".join(f"file '{p.name}'" for p in segment_paths) + "\n",
            encoding="utf-8",
            newline="\n",
        )

        # Run inside cwd=tmp_dir so `ass=subs.ass` needs zero drive/Unicode path escaping
        subprocess.run(
            [
                ffmpeg_exe,
                "-y",
                "-hide_banner",
                "-v",
                "warning",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                "concat.txt",
                "-vf",
                "ass=subs.ass",
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                preset,
                "-crf",
                str(crf),
                "-pix_fmt",
                "yuv420p",
                "-r",
                str(fps),
                "-video_track_timescale",
                str(timescale),
                "-map_metadata",
                "-1",
                "-movflags",
                "+faststart",
                str(out_mp4),
            ],
            cwd=str(tmp_dir),
            check=True,
        )

        out_probe = probe_video_ffmpeg(ffmpeg_exe, out_mp4)
        if out_probe["hasAudio"]:
            raise RuntimeError("Final MP4 unexpectedly contains an audio stream!")
        cut_times = [c["atSeconds"] for c in cut_points_meta]
        black_check = verify_black_screens(ffmpeg_exe, out_mp4, out_probe["decodedDurationSeconds"], cut_points=cut_times)

        # Compute omitted trailing segments per unique source for full auditability
        omitted_tails_meta = []
        for src_name, info in source_cache.items():
            src_dur = info["probe"]["decodedDurationSeconds"]
            used_clips = [c for c in clips_meta if c["sourceFile"] == src_name]
            max_used_end = max(c["trim"]["sourceEndSeconds"] for c in used_clips)
            min_used_start = min(c["trim"]["sourceStartSeconds"] for c in used_clips)
            tail_s = round(max(0.0, src_dur - max_used_end), 3)
            if tail_s >= 0.5 or min_used_start >= 0.5:
                omitted_tails_meta.append(
                    {
                        "sourceFile": src_name,
                        "sourceDurationSeconds": src_dur,
                        "omittedHeadSeconds": round(min_used_start, 3),
                        "omittedTailSeconds": tail_s,
                    }
                )

        # Export QA inspection screenshots (1 representative frame per clip) & subtitle-index.md
        check_dir = out_dir / "check-frames"
        if check_dir.exists():
            shutil.rmtree(check_dir)
        check_dir.mkdir(parents=True, exist_ok=True)
        exported_checks = []
        for cm in clips_meta:
            mid_t = round(cm["timeline"]["startSeconds"] + min(2.5, cm["timeline"]["durationSeconds"] * 0.5), 3)
            png_name = f"{cm['index']:02d}_{cm['id']}_{mid_t:06.2f}s.png"
            subprocess.run(
                [
                    ffmpeg_exe, "-y", "-hide_banner", "-v", "error",
                    "-ss", f"{mid_t:.3f}", "-i", out_mp4.name,
                    "-frames:v", "1", str(check_dir / png_name),
                ],
                cwd=str(out_mp4.parent),
                check=True,
            )
            exported_checks.append({"clipId": cm["id"], "atSeconds": mid_t, "file": f"check-frames/{png_name}"})

        idx_lines = [
            f"# {plan.get('title', 'CircuitGuard 0.2.5')} — 字幕索引 ({fmt_mmss(out_probe['decodedDurationSeconds'])})",
            "",
            "| # | 成片区间 | 片段 ID | 字幕正文 | 依据 |",
            "| ---: | --- | --- | --- | --- |",
        ]
        for s in subtitles_meta:
            idx_lines.append(
                f"| {s['index']} | `{s['timelineStartDisplay']}` – `{s['timelineEndDisplay']}` | `{s['clipId']}` | {s['text']} | `{s['evidenceRef']}` |"
            )
        (out_dir / "subtitle-index.md").write_text("\n".join(idx_lines) + "\n", encoding="utf-8", newline="\n")

        expected_dur = round(timeline_cursor, 3)
        dur_delta = round(abs(out_probe["decodedDurationSeconds"] - expected_dur), 3)
        manifest = {
            "schemaVersion": "1.2",
            "assembledAtUtc": datetime.now(timezone.utc).isoformat(),
            "releaseRevision": plan.get("releaseRevision", "ae64a5b"),
            "engineEvidenceRevision": plan.get("engineEvidenceRevision", "89387b4"),
            "title": plan.get("title", "CircuitGuard 0.2.5 (ae64a5b) 真实连续录屏成片（1.0x 原速）"),
            "realTimeOnly": True,
            "speedFactor": 1.0,
            "pseudoAnimations": False,
            "synthesizedNarration": False,
            "durationSeconds": out_probe["decodedDurationSeconds"],
            "durationDisplay": fmt_mmss(out_probe["decodedDurationSeconds"]),
            "durationDisplayPrecise": fmt_precise_time(out_probe["decodedDurationSeconds"]),
            "totalOmittedStaticWaitSeconds": round(sum(w["omittedWaitSeconds"] for w in omitted_waits_meta), 3),
            "audioMode": "none",
            "hardsub": True,
            "legacyFootageReused": False,
            "ffmpeg": {
                "source": "imageio_ffmpeg",
                "binary": Path(ffmpeg_exe).name,
            },
            "output": {
                "video": {
                    "file": out_mp4.name,
                    "bytes": out_mp4.stat().st_size,
                    "sha256": sha256_file(out_mp4),
                    **out_probe,
                    "crf": crf,
                    "preset": preset,
                    "audioCodec": None,
                },
                "subtitlesSrt": {
                    "file": out_srt.name,
                    "encoding": "utf-8",
                    "bytes": out_srt.stat().st_size,
                    "sha256": sha256_file(out_srt),
                    "cueCount": len(subtitles_meta),
                },
            },
            "uniqueSources": [
                {
                    "sourceFile": name,
                    "bytes": info["bytes"],
                    "sha256": info["sha256"],
                    "decodedDurationSeconds": info["probe"]["decodedDurationSeconds"],
                    "decodedFrames": info["probe"]["decodedFrames"],
                    "decodeVerified": info["probe"]["decodeVerified"],
                }
                for name, info in source_cache.items()
            ],
            "omittedStaticWaits": omitted_waits_meta,
            "omittedEdgeSegments": omitted_tails_meta,
            "clips": clips_meta,
            "cutPoints": cut_points_meta,
            "subtitles": subtitles_meta,
            "qaCheckFrames": exported_checks,
            "verification": {
                "allInputsVerified": True,
                "outputDecodeVerified": out_probe["decodeVerified"],
                "expectedDurationSeconds": expected_dur,
                "durationMatchDeltaSeconds": dur_delta,
                "blackScreenCheck": black_check,
                "privacyLeakFindings": [],
            },
        }
        manifest_text = json.dumps(manifest, indent=2, ensure_ascii=False) + "\n"
        leaks = scan_path_leaks(srt_text, out_srt.name) + scan_path_leaks(manifest_text, out_manifest.name)
        manifest["verification"]["privacyLeakFindings"] = leaks
        out_manifest.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

        print(
            f"[assemble] DONE: {out_mp4.name} ({manifest['durationDisplayPrecise']}, "
            f"{out_probe['decodedFrames']} frames, {len(subtitles_meta)} cues, "
            f"blackCheck={black_check['passed']}, leaks={len(leaks)})"
        )
        if not black_check["passed"] or dur_delta > 0.5 or leaks:
            print(f"[assemble] WARNING: Media/privacy check flagged issue (black={black_check['passed']}, durDelta={dur_delta}, leaks={leaks})", file=sys.stderr)
            return 2
        return 0
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def verify_only(video_path: Path) -> int:
    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    probe = probe_video_ffmpeg(ffmpeg_exe, video_path)
    black = verify_black_screens(ffmpeg_exe, video_path, probe["decodedDurationSeconds"])
    sha = sha256_file(video_path)
    summary = {
        "file": video_path.name,
        "bytes": video_path.stat().st_size,
        "sha256": sha,
        "legacy93d9f89Match": sha in LEGACY_93D9F89_SHA256,
        "probe": probe,
        "blackScreenCheck": {
            "passed": black["passed"],
            "blackDetectIntervals": black["blackDetectIntervals"],
            "sampleCount": black["sampleCount"],
            "blackSampleCount": black["blackSampleCount"],
        },
    }
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0 if (probe["decodeVerified"] and not probe["hasAudio"] and black["passed"] and not summary["legacy93d9f89Match"]) else 2


def main() -> int:
    parser = argparse.ArgumentParser(description="CircuitGuard 0.2.5 (ae64a5b) real-footage assembler & verifier")
    parser.add_argument("--plan", type=str, help="Timeline JSON plan file")
    parser.add_argument("--out-dir", type=str, default="tmp/record-ae64a5b/final", help="Output directory")
    parser.add_argument("--dry-run-plan", action="store_true", help="Validate plan JSON rules without encoding")
    parser.add_argument("--verify-only", type=str, help="Verify an existing MP4 file and print JSON report")
    args = parser.parse_args()

    if args.verify_only:
        return verify_only(Path(args.verify_only).resolve())
    if not args.plan:
        parser.error("--plan or --verify-only is required")
    return assemble(Path(args.plan).resolve(), Path(args.out_dir).resolve(), dry_run_plan=args.dry_run_plan)


if __name__ == "__main__":
    raise SystemExit(main())
