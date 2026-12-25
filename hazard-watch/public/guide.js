// Official guidance for each safety aspect, kept in the page so the rule still shows offline.
// Rules are our short wording. Links came from web search on 25 December 2026; only the OSHA 1910.37 page was opened to check it.
const HSE = "HSE, UK", OSHA = "OSHA, US";
export const GUIDE = {
  "people and behaviour": ["Remove the hazard first, then guard it. Rules and protective equipment come last.", OSHA, "https://www.osha.gov/safety-management/hazard-prevention"],
  "protective equipment": ["Protective equipment is the last resort. Where a risk remains, wear it the whole time.", HSE, "https://www.hse.gov.uk/ppe/managing-risk-using-ppe.htm"],
  "machinery and vehicles": ["Give people and vehicles separate routes, with marked crossings where they meet.", HSE, "https://www.hse.gov.uk/workplacetransport/separating.htm"],
  "electrical": ["Repair or replace damaged cables at once. Get advice before working within 6 metres of an overhead line.", HSE, "https://www.hse.gov.uk/electricity/information/overhead.htm"],
  "fire and emergency exits": ["Keep exit routes clear at all times. Nothing may be stored in them, even for a short time.", OSHA, "https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.37"],
  "slips, trips and falls": ["Keep walkways clear, with no obstructions or trailing wires, and clean up spills promptly.", HSE, "https://www.hse.gov.uk/slips/employers.htm"],
  "work at height": ["Avoid work at height where you can. Otherwise use equipment that prevents a fall.", HSE, "https://www.hse.gov.uk/work-at-height/introduction.htm"],
  "storage and handling": ["Inspect racking and shelving, and keep loads within the rated capacity.", OSHA, "https://www.osha.gov/warehousing/hazards-solutions"],
  "chemicals and environment": ["Label every container and keep chemicals that react together apart.", HSE, "https://www.hse.gov.uk/coshh/basics/assessment.htm"],
  "ergonomics": ["Avoid the lift if you can, or use a lifting aid. Keep loads close to the waist.", HSE, "https://www.hse.gov.uk/msd/manual-handling/good-handling-technique.htm"],
  "housekeeping": ["Stored materials must not block aisles, stairs, exits or fire equipment.", "CCOHS, Canada", "https://www.ccohs.ca/oshanswers/hsprograms/housekeeping/house.pdf"],
};
export const GUIDE_5S = "https://www.epa.gov/sustainability/lean-thinking-and-methods-5s";
