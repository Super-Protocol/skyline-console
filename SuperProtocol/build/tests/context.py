"""Import the bundled release modules without installing them."""
import sys
from pathlib import Path

BUILD = str(Path(__file__).resolve().parents[1])
if BUILD not in sys.path:
    sys.path.insert(0, BUILD)
