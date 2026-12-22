import type { TransferPartner } from "@/lib/types";

// Bank points → airline/hotel transfer map — the core "intelligence layer" of the app.
// Ratios marked "sourced" come from published bank pages; others are estimated because
// most Bahrain issuers don't publish a fixed conversion rate (see nuqati/README.md).
export const TRANSFER_PARTNERS: TransferPartner[] = [
  // ---------------- BisB Rewards ----------------
  {
    fromProgramId: "bisb-rewards",
    toProgramId: "saudia-alfursan",
    ratioLabel: "1,000 BisB Points = 650 AlFursan Miles (sourced: bisb.com/en/products/bisb-rewards)",
    ratioFromPerTo: 1000 / 650,
    transferTimeDays: "2 business days (sourced)",
    isActive: true,
    sweetSpot: "The only BisB transfer ratio Bahrain Islamic Bank publishes",
  },
  {
    fromProgramId: "bisb-rewards",
    toProgramId: "gulf-air-falconflyer",
    ratioLabel: "Direct point-to-mile transfer — exact ratio not publicly disclosed",
    transferTimeDays: "Not specified",
    isActive: true,
  },
  {
    fromProgramId: "bisb-rewards",
    toProgramId: "etihad-guest",
    ratioLabel: "Direct conversion option — exact ratio not publicly disclosed",
    isActive: true,
  },
  {
    fromProgramId: "bisb-rewards",
    toProgramId: "landmark-shukran",
    ratioLabel: "Direct conversion option — exact ratio not publicly disclosed",
    isActive: true,
  },

  // ---------------- CrediMax Thameen — the widest transfer network in Bahrain ----------------
  {
    fromProgramId: "thameen-loyalty",
    toProgramId: "gulf-air-falconflyer",
    ratioLabel: "Available — ratio not publicly disclosed",
    isActive: true,
    sweetSpot: "One of 11+ Thameen airline/hotel partners (sourced: credimax.com.bh/thameen-loyalty)",
  },
  { fromProgramId: "thameen-loyalty", toProgramId: "saudia-alfursan", ratioLabel: "Available — ratio not publicly disclosed", isActive: true },
  { fromProgramId: "thameen-loyalty", toProgramId: "avios", ratioLabel: "Available — ratio not publicly disclosed", isActive: true },
  { fromProgramId: "thameen-loyalty", toProgramId: "etihad-guest", ratioLabel: "Available — ratio not publicly disclosed", isActive: true },
  { fromProgramId: "thameen-loyalty", toProgramId: "accor-all", ratioLabel: "Available — ratio not publicly disclosed", isActive: true },
  { fromProgramId: "thameen-loyalty", toProgramId: "turkish-miles-smiles", ratioLabel: "Available — ratio not publicly disclosed", isActive: true },
  { fromProgramId: "thameen-loyalty", toProgramId: "flynas-nasmiles", ratioLabel: "Available — ratio not publicly disclosed", isActive: true },
  { fromProgramId: "thameen-loyalty", toProgramId: "airasia-points", ratioLabel: "Available — ratio not publicly disclosed", isActive: true },
  { fromProgramId: "thameen-loyalty", toProgramId: "radisson-rewards", ratioLabel: "Available — ratio not publicly disclosed", isActive: true },

  // ---------------- Al Salam Bank ----------------
  {
    fromProgramId: "alsalam-cashback",
    toProgramId: "gulf-air-falconflyer",
    ratioLabel: "Automated Gulf Air Miles Scheme — cardholders can opt to route spend directly into Falconflyer instead of cashback (sourced)",
    isActive: true,
    sweetSpot: "Choose this scheme at account setup instead of the 5% automated cashback scheme",
  },

  // ---------------- KFH Bahrain Pearl Points — confirmed multi-partner network (sourced Oct 2026) ----------------
  {
    fromProgramId: "kfh-bahrain-rewards",
    toProgramId: "gulf-air-falconflyer",
    ratioLabel: "Sourced as a real Pearl Points transfer partner (bh.kfh.com); exact ratio not published — estimated ≈1.4 pts : 1 mile",
    ratioFromPerTo: 1.4,
    isActive: true,
    sweetSpot: "One of 5 confirmed Pearl Points airline partners: Falconflyer, Emirates Skywards, Etihad Guest, Qatar Airways Privilege Club (Avios), Shukran",
  },
  {
    fromProgramId: "kfh-bahrain-rewards",
    toProgramId: "emirates-skywards",
    ratioLabel: "Sourced as a real Pearl Points transfer partner (bh.kfh.com/personal/credit-cards/platinum-credit-card) — ratio not publicly disclosed",
    isActive: true,
  },
  {
    fromProgramId: "kfh-bahrain-rewards",
    toProgramId: "etihad-guest",
    ratioLabel: "Sourced as a real Pearl Points transfer partner (bh.kfh.com) — ratio not publicly disclosed",
    isActive: true,
  },
  {
    fromProgramId: "kfh-bahrain-rewards",
    toProgramId: "avios",
    ratioLabel: "Sourced as a real Pearl Points transfer partner via Qatar Airways Privilege Club (bh.kfh.com) — ratio not publicly disclosed",
    isActive: true,
  },
  {
    fromProgramId: "kfh-bahrain-rewards",
    toProgramId: "landmark-shukran",
    ratioLabel: "Sourced as a real Pearl Points transfer partner (bh.kfh.com) — ratio not publicly disclosed",
    isActive: true,
  },

  // ---------------- HSBC, Standard Chartered, BBK — estimated, not covered by sourced research ----------------
  {
    fromProgramId: "hsbc-air-miles",
    toProgramId: "gulf-air-falconflyer",
    ratioLabel: "HSBC confirms Air Miles earning; transfer ratio not published — estimated ≈1.3 pts : 1 mile",
    ratioFromPerTo: 1.3,
    isActive: true,
  },
  {
    fromProgramId: "hsbc-air-miles",
    toProgramId: "saudia-alfursan",
    ratioLabel: "Estimated ≈1.5 pts : 1 mile — not independently verified",
    ratioFromPerTo: 1.5,
    isActive: true,
  },
  {
    fromProgramId: "sc-360-rewards",
    toProgramId: "gulf-air-falconflyer",
    ratioLabel: "SC confirms airline transfer is offered; specific partner/ratio not published — estimated ≈1.2 pts : 1 mile",
    ratioFromPerTo: 1.2,
    isActive: true,
  },
  // BBK's own-branded cards were found (Dec 2026, TinyFish) to earn Thameen points, the same
  // program as CrediMax — see thameen-loyalty above for its real transfer partners. The
  // previously-modeled "bbk-rewardz" program and this estimated transfer row were removed.

  // ---------------- Cashback-only, no airline transfer ----------------
  { fromProgramId: "nbb-points", toProgramId: "gulf-air-falconflyer", ratioLabel: "No airline transfer offered — cashback, charity and Ministry raffle entries only (sourced)", isActive: false },
  { fromProgramId: "khaleeji-rewards", toProgramId: "gulf-air-falconflyer", ratioLabel: "Earns Falconflyer miles directly alongside cashback — no separate transfer step needed (sourced)", isActive: false },
  { fromProgramId: "nbk-bahrain-rewards", toProgramId: "gulf-air-falconflyer", ratioLabel: "No airline transfer offered — travel booking, catalog or cashback only (sourced)", isActive: false },
];

export const transfersFrom = (programId: string) =>
  TRANSFER_PARTNERS.filter((t) => t.fromProgramId === programId);
