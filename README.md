# Signal Workbench

An interactive walkthrough of the six-stage CMPS 301 processor design.

Open the published GitHub Pages site to run the simulator, or download
`Processor-Simulation.html` and open it directly for offline use.

To run the source locally, use `python -m http.server 8000 --bind 127.0.0.1`
from the repository root and open `http://127.0.0.1:8000/`.
Run the simulation checks with `node --test tests/*.test.mjs`.
Rebuild the offline copy with `python scripts/build_offline.py`.
