#!/usr/bin/env python3
"""Grayscale std for each PNG frame and mean absolute difference between consecutive frames.

Usage: python frame_stats.py frame1.png frame2.png ...
Prints one JSON object.
"""
import json
import sys

import numpy as np
from PIL import Image


def main():
    paths = sys.argv[1:]
    frames = []
    diffs = []
    prev = None
    for p in paths:
        arr = np.asarray(Image.open(p).convert("L"), dtype=np.float32)
        frames.append(
            {
                "path": p,
                "std": round(float(arr.std()), 2),
                "mean": round(float(arr.mean()), 2),
                "darkPct": round(float((arr < 12).mean()) * 100, 2),
            }
        )
        if prev is not None:
            diffs.append(round(float(np.abs(arr - prev).mean()), 3))
        prev = arr
    stds = [f["std"] for f in frames]
    print(
        json.dumps(
            {
                "frames": frames,
                "diffs": diffs,
                "minStd": min(stds) if stds else 0.0,
                "maxDiff": max(diffs) if diffs else 0.0,
                "minDiff": min(diffs) if diffs else 0.0,
                "distinctPairs": sum(1 for d in diffs if d > 0.1),
            }
        )
    )


if __name__ == "__main__":
    main()
