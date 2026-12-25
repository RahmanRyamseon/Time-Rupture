// The violations this tool knows about, by safety aspect. One list, two uses: the full report's prompt
// (src/worker.js) and "What it looks for" on the page. Our own short wording, collected on 25 December 2026.
// Each item names its source, except gear that only the site's own rules can require.
export const SOURCES = {
  top10: ["OSHA, ten most cited standards", "https://www.osha.gov/top10citedstandards"],
  warehouse: ["OSHA, warehousing hazards", "https://www.osha.gov/warehousing/hazards-solutions"],
  guards: ["OSHA 1910.212, machine guards", "https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.212"],
  drives: ["OSHA 1910.219, belts, gears and chains", "https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.219"],
  grinder: ["OSHA, grinder checklist", "https://www.osha.gov/machine-guarding/new-grinder-checklist"],
  forklift: ["OSHA, forklift load handling", "https://www.osha.gov/etools/powered-industrial-trucks/operating-forklift/load-handling"],
  electric: ["OSHA 1910.303, electrical", "https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.303"],
  cords: ["OSHA 1910.305, wiring and cords", "https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.305"],
  exits: ["OSHA 1910.37, exit routes", "https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.37"],
  extinguisher: ["OSHA 1910.157, fire extinguishers", "https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.157"],
  cylinders: ["OSHA 1910.253, gas cylinders and welding", "https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.253"],
  floors: ["OSHA 1910.22, floors", "https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.22"],
  storage: ["OSHA 1910.176, aisles and storage", "https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.176"],
  workshop: ["HSE, what inspectors look for in a workshop", "https://www.hse.gov.uk/engineering/getting-started.htm"],
  lifting: ["HSE, good handling technique", "https://www.hse.gov.uk/msd/manual-handling/good-handling-technique.htm"],
  // What people who inspect sites say online. Opinions, not rules.
  missed: ["Reddit, violations people underestimate", "https://www.reddit.com/r/WorkplaceSafety/comments/1uq73cm/"],
  common: ["Reddit, most common hazards at work", "https://www.reddit.com/r/SafetyProfessionals/comments/1n9jr8a/"],
  spot: ["Reddit, violations spotted in one photo", "https://www.reddit.com/r/SafetyProfessionals/comments/1u8nqbc/"],
  shop: ["Reddit, a small workshop reviewed", "https://www.reddit.com/r/SafetyProfessionals/comments/17zqi2b/"],
};

export const VIOLATIONS = {
  "people and behaviour": [
    ["Riding on forks, a pallet or a load", "warehouse"],
    ["Hands or body inside a machine's danger area", "guards"],
    ["Gloves, loose sleeves, long hair or jewellery near spinning parts", "workshop"],
    ["Walking or working close to moving forklifts with no barrier", "common"],
    ["Smoking or open flame at a battery charging point", "warehouse"],
  ],
  "protective equipment": [
    ["No eye protection while grinding, cutting or handling chemicals", "top10"],
    ["No face shield, gloves or apron at battery or chemical work", "warehouse"],
    ["No breathing protection in dust, fumes or spray", "top10"],
    ["No hard hat or hi-vis vest where the site requires it"],
  ],
  "machinery and vehicles": [
    ["Guard missing, open or removed where the machine cuts, presses or shapes", "guards"],
    ["Belts, pulleys, gears, chains or shafts within reach and uncovered", "drives"],
    ["Conveyor pinch points without a guard", "warehouse"],
    ["Fan blades low down with no guard or wide gaps in it", "guards"],
    ["Door switch bypassed, taped or held with a magnet", "missed"],
    ["Grinder with no guard, or a wide gap at the work rest", "grinder"],
    ["Loose workpiece or vice on a drill press", "shop"],
    ["Machine being repaired with no lock or tag on its switch", "top10"],
    ["Forklift driver without a seat belt", "warehouse"],
    ["Forklift load too high, off centre, damaged or not fully on the forks", "forklift"],
    ["Lorry being loaded with no wheel chocks", "forklift"],
  ],
  "electrical": [
    ["Goods or equipment stored in front of an electrical panel", "electric"],
    ["Panel, socket or junction box open, or its cover missing", "electric"],
    ["Bare or damaged wires, or a broken plug", "warehouse"],
    ["Extension cord used as fixed wiring, or run through a doorway", "cords"],
    ["Electrical equipment in a wet place", "electric"],
  ],
  "fire and emergency exits": [
    ["Exit door or route blocked, narrowed or locked", "exits"],
    ["Exit sign missing, broken or hidden", "exits"],
    ["Fire extinguisher blocked, hidden, on the floor or missing", "extinguisher"],
    ["Cardboard, oil or other fuel near sparks, heat or welding", "shop"],
    ["Goods or cabinets close to sprinklers", "spot"],
  ],
  "slips, trips and falls": [
    ["Oil, water or other liquid on the floor", "floors"],
    ["Cables, hoses or loose items across a walkway", "warehouse"],
    ["Holes, ruts, broken or raised flooring", "warehouse"],
    ["Stairs with no handrail", "warehouse"],
  ],
  "work at height": [
    ["Open edge, platform or loading dock with no rail", "warehouse"],
    ["Open pit, tank or floor opening with no cover or rail", "storage"],
    ["Ladder damaged, on a box or pallet, or in a doorway", "warehouse"],
    ["Standing on the top of a ladder, or carrying a load up it", "warehouse"],
  ],
  "storage and handling": [
    ["Stack leaning, too high or not secured", "storage"],
    ["Rack bent, damaged or without upright guards", "warehouse"],
    ["Heavy items on high shelves", "warehouse"],
    ["Broken pallets, or goods loose on them", "forklift"],
    ["Gas cylinder not chained, or stored without its cap", "cylinders"],
  ],
  "chemicals and environment": [
    ["Container without a label", "warehouse"],
    ["Chemicals kept in drinks bottles or cups", "missed"],
    ["Drums with no tray to catch leaks, or in a forklift route", "warehouse"],
    ["Container or machine leaking", "floors"],
  ],
  "ergonomics": [
    ["Lifting with a bent or twisted back", "lifting"],
    ["Carrying a load that is far from the body or hard to manage alone", "lifting"],
  ],
  "housekeeping": [
    ["Aisles not marked, or goods left in them", "storage"],
    ["Metal chips, scrap, dust or rubbish building up", "workshop"],
    ["Tools and materials with no set place", "shop"],
  ],
};

// Common violations a picture cannot show. The page lists them so that nobody reads a clean result as a full inspection.
export const NOT_VISIBLE = [
  "Training and forklift licences", "Lockout and chemical safety paperwork", "Mask fit tests and health checks",
  "Noise, fumes and vibration levels", "Whether a machine is really isolated from power", "Inspection dates and rated loads",
  "Entry permits for tanks and pits", "Whether an exit door opens from the inside",
];
