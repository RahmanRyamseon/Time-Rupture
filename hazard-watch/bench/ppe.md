# Hard hat check: what the public photo sets taught it

25 December 2026, online check (`@cf/google/gemma-4-26b-a4b-it`, longest side 1024 px). No photo from these sets is in this
repository or on the site.

| Set | Licence | Used for |
|---|---|---|
| [CCTV PPE compliance](https://huggingface.co/datasets/Simuletic/cctv-ppe-compliance-detection-dataset), Simuletic | CC BY-NC 4.0 | measuring only; computer-made scenes |
| [Hard Hat Detection](https://huggingface.co/datasets/Voxel51/hard-hat-detection), Voxel51 copy | CC0 | measuring |
| [Safe and Unsafe Behaviours](https://huggingface.co/datasets/Voxel51/Safe_and_Unsafe_Behaviours), Önal and Dandıl | CC BY 4.0 | false alarms in a factory without hard hats |

**The change:** the model now writes down each person and what is on their head before it lists hazards.

Counted: a finding that mentions a head, hat or helmet, on photos whose labels include at least one bare head ("caught") or none
("false alarms").

| Quick check, CCTV scenes | Before | After |
|---|---|---|
| 40 tuning photos: missing hats caught | 3 of 20 | 15 of 20 |
| 40 tuning photos: false alarms | 2 of 20 | 0 of 20 |
| **66 photos not used for tuning: caught** | **10 of 33** | **19 of 33 (58%)** |
| **66 photos not used for tuning: false alarms** | **2 of 33** | **3 of 33 (9%)** |

**Still below the gate.** False alarms are within 10%, but 58% caught is far from the 85% the bench asks for. An empty result
does not mean that everyone is wearing a hard hat.

| Full report, CCTV scenes | Caught | False alarms |
|---|---|---|
| Before, 24 photos | 4 of 12 | 0 of 12 |
| After, 21 other photos not used for tuning | 10 of 15 | 1 of 6 |

The two report rows are different photos and few of them, so read them as a direction, not a rate.

Side effects seen with the new quick check:

- Factory without hard hats, 15 frames: 3 false hard hat alarms, 0 before on the same source. Expect some where hard hats are not
  required. A sentence telling the model where they are expected did not help and caught fewer (12 of 20).
- Everyday shop aisles, 3 photos: no alarms.
- 20 photos of workers in helmets: 2 protective equipment alarms.

Not learned: overloaded forklifts, opened panel covers and leaving the marked walkway. The factory set labels them, but by that
site's own rules, and the quick check has no class for them. It raised nothing on any of those frames.

## Offline check

The on-device hard hat question was not changed. On 32 CCTV photos not used for tuning, at 640 px on a CPU:

| Question | Caught | False alarms |
|---|---|---|
| Current one, cut-off 0.6 | 9 of 16 | 2 of 16 |
| Current one above 0.5, and "Is every worker wearing a hard hat?" below 0.65 | 11 of 16 | 3 of 16 |

The second question alone got 27 of the first 28 photos right, then gave 7 false alarms on 16 new ones. The pair
is not clearly better and adds a question to every check. In two of two factory frames without hard hats the current question
raised an alarm.
