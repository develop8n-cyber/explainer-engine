#!/usr/bin/env python3
"""Assemble per-scene edge-tts WAV clips into one voice track for the film.

Voice-first timeline (see docs/schema.md):
  scene i starts at  sum_{j<i}(audioDuration_j + 0.35)
  film duration = last scene end + 0.8

core/audio/mix_master.py extends the mix to  voice_offset + len(voice)/SR + 0.6.
We therefore write a voice track of length (film duration - 0.6) and mix with
--voice-offset 0, so the master mix comes out at exactly the film duration.

This script also refuses silent audio: every scene clip must have real signal
(peak >= 300 of 32768 and RMS >= -50 dBFS), otherwise it exits 1 with the
offending scene named. Stdlib only (wave/array/json/math).

Usage:
  python tools/assemble_voice.py --timings out/dns/timings.json --out out/dns/voice.wav \
      [--report out/dns/voice-report.json]
"""
import argparse
import array
import json
import math
import os
import sys
import wave

SR = 48000
CH = 2
SW = 2
FRAME_BYTES = CH * SW
MIX_TAIL = 0.6  # seconds mix_master.py adds after the voice track
PEAK_MIN = 300          # of 32768 (~ -40.8 dBFS)
RMS_DBFS_MIN = -50.0


def db(x):
    return 20.0 * math.log10(max(x, 1e-9))


def read_wav(path):
    if not os.path.isfile(path):
        raise RuntimeError(f"missing WAV file: {path}")
    with wave.open(path, "rb") as w:
        if w.getframerate() != SR or w.getnchannels() != CH or w.getsampwidth() != SW:
            raise RuntimeError(
                f"{path}: expected {SR} Hz / {CH} ch / {SW * 8}-bit WAV, "
                f"got {w.getframerate()} Hz / {w.getnchannels()} ch / {w.getsampwidth() * 8}-bit"
            )
        return w.readframes(w.getnframes())


def clip_stats(raw):
    a = array.array("h")
    a.frombytes(raw)
    if not a:
        return 0, -120.0, -120.0
    peak = max(max(a), -min(a))
    step = 8
    sub = a[::step]
    mean_sq = sum(x * x for x in sub) / max(1, len(sub))
    rms = math.sqrt(mean_sq)
    return peak, round(db(peak / 32768.0), 2), round(db(rms / 32768.0), 2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--timings", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--report", default=None)
    ap.add_argument("--root", default=".")
    args = ap.parse_args()

    with open(args.timings, "r", encoding="utf-8") as f:
        timings = json.load(f)

    duration = float(timings["duration"])
    scenes = timings["scenes"]
    track_dur = round(duration - MIX_TAIL, 4)
    total_frames = max(1, int(round(track_dur * SR)))
    buf = bytearray(total_frames * FRAME_BYTES)

    report = {
        "ok": True,
        "sampleRate": SR,
        "channels": CH,
        "filmDuration": duration,
        "voiceTrackDuration": round(total_frames / SR, 4),
        "scenes": [],
    }
    problems = []

    for sc in scenes:
        wav_rel = sc.get("audioFile")
        wav_path = wav_rel if os.path.isabs(wav_rel or "") else os.path.join(args.root, wav_rel or "")
        raw = read_wav(wav_path)
        clip_frames = len(raw) // FRAME_BYTES
        peak, peak_db, rms_db = clip_stats(raw)
        silent = peak < PEAK_MIN or rms_db < RMS_DBFS_MIN
        start_frame = int(round(float(sc["start"]) * SR))
        copy_frames = max(0, min(clip_frames, total_frames - start_frame))
        if copy_frames > 0:
            buf[start_frame * FRAME_BYTES:(start_frame + copy_frames) * FRAME_BYTES] = raw[:copy_frames * FRAME_BYTES]
        entry = {
            "index": sc.get("index"),
            "file": wav_rel,
            "clipDuration": round(clip_frames / SR, 3),
            "placedAt": sc.get("start"),
            "placedFrames": copy_frames,
            "peak": peak,
            "peakDbfs": peak_db,
            "rmsDbfs": rms_db,
            "silent": silent,
        }
        report["scenes"].append(entry)
        if silent:
            problems.append(
                f"scene {sc.get('index')} ({wav_rel}) is SILENT: peak {peak}/32768 ({peak_db} dBFS), RMS {rms_db} dBFS"
            )
        if copy_frames < clip_frames - 8:
            problems.append(
                f"scene {sc.get('index')} clip overruns the voice track by {(clip_frames - copy_frames) / SR:.3f}s"
            )

    if problems:
        report["ok"] = False
        report["problems"] = problems
        if args.report:
            os.makedirs(os.path.dirname(os.path.abspath(args.report)), exist_ok=True)
            with open(args.report, "w", encoding="utf-8") as f:
                json.dump(report, f, indent=2)
        for p in problems:
            print("VOICE CHECK FAILED: " + p, file=sys.stderr)
        sys.exit(1)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with wave.open(args.out, "wb") as w:
        w.setnchannels(CH)
        w.setsampwidth(SW)
        w.setframerate(SR)
        w.writeframes(bytes(buf))
    report["out"] = args.out
    report["bytes"] = len(buf)
    if args.report:
        os.makedirs(os.path.dirname(os.path.abspath(args.report)), exist_ok=True)
        with open(args.report, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)
    print(json.dumps({"ok": True, "out": args.out, "voiceTrackDuration": report["voiceTrackDuration"],
                      "scenes": [{"index": s["index"], "rmsDbfs": s["rmsDbfs"], "peakDbfs": s["peakDbfs"]} for s in report["scenes"]]}))


if __name__ == "__main__":
    main()
