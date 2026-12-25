#!/usr/bin/env python3
"""Stage A voice lab for the 3D story pipeline.

Lists every English edge-tts voice, synthesizes the standard test sentence with
every English voice that edge-tts actually offers at rates -10%, +0% and +5%,
and checks whether edge_tts.Communicate accepts a pitch argument.

Usage:
  python3 tools/story-voice-lab.py --out out/voices [--raw-list out/voices/edge-tts-voices.txt]

The script never prints credentials and only talks to the public edge-tts
service through the installed edge-tts package.
"""
import argparse
import asyncio
import inspect
import json
import os
import sys
import time

import edge_tts

TEST_SENTENCE = "A small fox found a lantern in the snow, and the old owl whispered: do not touch it."
RATES = ["-10%", "+0%", "+5%"]
NAMED_CANDIDATES = [
    "en-GB-RyanNeural",
    "en-GB-SoniaNeural",
    "en-US-GuyNeural",
    "en-US-JennyNeural",
    "en-US-AriaNeural",
    "en-GB-ThomasNeural",
    "en-US-AnaNeural",
    "en-GB-MaisieNeural",
]
DEFAULTS = {"riddle": "en-GB-RyanNeural", "fable": "en-US-GuyNeural"}
CONCURRENCY = 3


async def synth_one(voice: str, rate: str, out_mp3: str, pitch: str = None) -> dict:
    kwargs = {"rate": rate, "boundary": "WordBoundary"}
    if pitch is not None:
        kwargs["pitch"] = pitch
    t0 = time.time()
    audio = bytearray()
    words = 0
    try:
        comm = edge_tts.Communicate(TEST_SENTENCE, voice=voice, **kwargs)
        async for chunk in comm.stream():
            if chunk.get("type") == "audio":
                audio.extend(chunk["data"])
            elif chunk.get("type") == "WordBoundary":
                words += 1
        with open(out_mp3, "wb") as f:
            f.write(bytes(audio))
        ok = len(audio) > 512
        return {
            "ok": ok,
            "bytes": len(audio),
            "wordBoundaries": words,
            "seconds": round(time.time() - t0, 2),
            "error": None if ok else "empty audio stream",
        }
    except Exception as e:  # noqa: BLE001 - report every provider failure
        return {
            "ok": False,
            "bytes": 0,
            "wordBoundaries": 0,
            "seconds": round(time.time() - t0, 2),
            "error": f"{type(e).__name__}: {e}",
        }


async def run_limited(coros, limit):
    sem = asyncio.Semaphore(limit)
    results = []

    async def wrapped(coro):
        async with sem:
            results.append(await coro)

    await asyncio.gather(*(wrapped(c) for c in coros))
    return results


async def main_async(args):
    os.makedirs(os.path.join(args.out, "samples"), exist_ok=True)
    raw = await edge_tts.list_voices()
    with open(os.path.join(args.out, "all-voices.json"), "w", encoding="utf-8") as f:
        json.dump(raw, f, indent=2, ensure_ascii=False)

    english = []
    for v in raw:
        short = v.get("ShortName") or ""
        locale = v.get("Locale") or ""
        if short.startswith("en-") or locale.startswith("en-"):
            english.append(
                {
                    "shortName": short,
                    "locale": locale,
                    "gender": v.get("Gender"),
                    "friendlyName": v.get("FriendlyName"),
                    "voiceTag": v.get("VoiceTag"),
                }
            )
    english.sort(key=lambda x: x["shortName"])

    # Candidate voices: every listed English voice plus the named candidates
    # that edge-tts no longer lists (the service may still synthesize them).
    listed_names = [e["shortName"] for e in english]
    candidate_names = listed_names + [n for n in NAMED_CANDIDATES if n not in listed_names]
    extra_candidates = [n for n in NAMED_CANDIDATES if n not in listed_names]

    samples = []
    reports = []
    tasks = []
    for name in candidate_names:
        for rate in RATES:
            slug = rate.replace("+", "p").replace("-", "m").replace("%", "pct")
            out_mp3 = os.path.join(args.out, "samples", f"{name}__{slug}.mp3")

            async def job(name=name, rate=rate, out_mp3=out_mp3):
                res = await synth_one(name, rate, out_mp3)
                samples.append({"voice": name, "rate": rate, "file": out_mp3.replace("\\", "/"), **res})
                return None

            tasks.append(job())

    await run_limited(tasks, CONCURRENCY)

    ok_voices = sorted({s["voice"] for s in samples if s["ok"]})
    failed_voices = sorted({s["voice"] for s in samples if not s["ok"]} - set(ok_voices))
    for name in sorted({s["voice"] for s in samples}):
        rows = [s for s in samples if s["voice"] == name]
        reports.append(
            {
                "voice": name,
                "okRates": [r["rate"] for r in rows if r["ok"]],
                "failedRates": [{"rate": r["rate"], "error": r["error"]} for r in rows if not r["ok"]],
                "allRatesOk": all(r["ok"] for r in rows),
                "bytes": {r["rate"]: r["bytes"] for r in rows},
            }
        )

    # Pitch check: inspect the signature and try one real request.
    sig = inspect.signature(edge_tts.Communicate.__init__)
    sig_has_pitch = "pitch" in sig.parameters
    pitch_sample = os.path.join(args.out, "samples", "pitch-test__en-GB-RyanNeural__p10Hz.mp3")
    pitch_voice = "en-GB-RyanNeural" if "en-GB-RyanNeural" in ok_voices else (ok_voices[0] if ok_voices else "en-US-GuyNeural")
    if pitch_voice != "en-GB-RyanNeural":
        pitch_sample = os.path.join(args.out, "samples", f"pitch-test__{pitch_voice}__p10Hz.mp3")
    pitch_res = await synth_one(pitch_voice, "+0%", pitch_sample, pitch="+10Hz")
    pitch = {
        "signatureHasPitch": sig_has_pitch,
        "testedVoice": pitch_voice,
        "accepted": bool(pitch_res["ok"]),
        "bytes": pitch_res["bytes"],
        "error": pitch_res["error"],
        "file": pitch_sample.replace("\\", "/"),
        "note": "accepted means Communicate(pitch='+10Hz') returned audio without error",
    }

    defaults = {}
    for fmt, voice in DEFAULTS.items():
        rows = [s for s in samples if s["voice"] == voice]
        defaults[fmt] = {
            "voice": voice,
            "listedInEdgeTts": any(e["shortName"] == voice for e in english),
            "allRatesOk": bool(rows) and all(r["ok"] for r in rows),
        }

    report = {
        "ok": True,
        "testSentence": TEST_SENTENCE,
        "rates": RATES,
        "englishVoiceCount": len(english),
        "englishVoices": [e["shortName"] for e in english],
        "englishVoiceDetails": english,
        "namedCandidates": [
            {
                "voice": n,
                "listedInEdgeTts": any(e["shortName"] == n for e in english),
                "synthOk": n in ok_voices,
            }
            for n in NAMED_CANDIDATES
        ],
        "extraCandidatesAttempted": extra_candidates,
        "synthesizedVoices": ok_voices,
        "synthesizedListedVoices": [v for v in ok_voices if v in listed_names],
        "synthesizedOnlyCandidates": [v for v in ok_voices if v not in listed_names],
        "failedVoices": failed_voices,
        "defaults": defaults,
        "pitch": pitch,
        "voiceReports": reports,
        "samples": samples,
        "edgeTtsVersion": getattr(edge_tts, "__version__", None),
        "finishedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    with open(os.path.join(args.out, "voices-report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False)
    print(json.dumps({
        "ok": True,
        "englishVoiceCount": len(english),
        "okVoices": len(ok_voices),
        "failedVoices": failed_voices,
        "defaults": defaults,
        "pitchAccepted": pitch["accepted"],
        "samples": len(samples),
    }, indent=2))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="out/voices")
    args = ap.parse_args()
    asyncio.run(main_async(args))


if __name__ == "__main__":
    main()
