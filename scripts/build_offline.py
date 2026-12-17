"""Build the portable HTML walkthrough with no server or external assets."""

from base64 import b64encode
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]


def build():
    html = (ROOT / "index.html").read_text(encoding="utf-8-sig")
    html = re.sub(r'<link [^>]*fonts[.]googleapis[.]com[^>]*>', '', html)
    css = (ROOT / "styles.css").read_text(encoding="utf-8-sig")
    loader = re.compile(r'<script type="importmap">\s*(.*?)\s*</script>', re.S)
    source_map = json.loads(loader.search(html)[1])
    for name, source in source_map["imports"].items():
        text = (ROOT / source.split("?", 1)[0]).read_text(encoding="utf-8-sig")
        encoded = b64encode(text.encode("utf-8")).decode("ascii")
        source_map["imports"][name] = "data:text/javascript;base64," + encoded

    inventory = json.loads((ROOT / "assets/schematic-inventory.json").read_text(encoding="utf-8"))
    assets = {
        "markup": (ROOT / "assets/processor.svg").read_text(encoding="utf-8"),
        "inventory": {
            "svg": {"viewBox": inventory["svg"]["viewBox"]},
            "cells": {
                identifier: {
                    "svgSelector": cell["svgSelector"],
                    "bus": cell.get("bus"),
                    "route": {"selector": cell["route"]["selector"]} if cell.get("route") else None,
                }
                for identifier, cell in inventory["cells"].items()
            },
        },
    }
    data = json.dumps(assets, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")
    html = loader.sub(lambda _: '<script type="importmap">' + json.dumps(source_map) + "</script>", html, count=1)
    stylesheet = r'<link rel="stylesheet" href="\./styles\.css(?:\?[^"]*)?">'
    html = re.sub(stylesheet, lambda _: "<style>\n" + css + "\n</style>", html, count=1)
    html = html.replace("<!-- embedded-schematic -->", '<script type="application/json" id="schematic-assets">' + data + "</script>", 1)
    target = ROOT / "Processor-Simulation.html"
    target.write_text(html, encoding="utf-8", newline="\n")
    print(f"{target.name} built ({target.stat().st_size:,} bytes)")


if __name__ == "__main__":
    build()


