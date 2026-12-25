# On-device check: how the cut-offs were set

25 December 2026. `Qwen3.5-2B-ONNX`, q4, longest side 640 px (the fire question 512 px), run on a CPU in Node. 15 photos
from Wikimedia Commons, judged by eye, not by a safety specialist.

**This is not a validation.** The questions and cut-offs in `public/checklist.js` were chosen on these same photos, so real use
will do worse. Before relying on it, score it on photos it has not seen.

18 alarms: 12 right, 2 wrong, 4 the photo does not settle.

| Photo | Alarms | Judgement |
|---|---|---|
| Shop, exit behind a pallet | blocked exit | right |
| Ladder on overhead wires, in a road | wires, height | right; missed the traffic and the bare head |
| Cluttered store | blocked exit, loose items | first wrong (no door in view), second right |
| Emergency exit behind a belt barrier | blocked exit | right |
| Fire door sign | none | right |
| Factory fire, 1954 | fire, wet floor, loose items | first right, others unclear |
| Forklift loading a container | none | right |
| Worker on a stepladder at a house | height, no hard hat, loose items | first two right, third unclear |
| Worker on a ladder at a shop sign | height, no hard hat | right |
| Road crew in a ditch, all in helmets | wires, loose items | first unclear (cables or hoses), second right |
| Flooded corridor | wet floor, loose items | first right, second wrong |
| Worker with helmet and visor | none | right |
| Three tidy shop aisles | none | right |

Left out after testing:

- **Vehicle near a person.** At a cut-off of 0.5, two of three alarms were wrong. The online check still covers it.
- **Free-text reports.** Asked to list hazards, the 2B model reported dangling wires in a tidy shop aisle, and the 0.8B model saw
  no hazard in any of three photos, the blocked exit included.
