/* ==========================================================================
   Digital House Tax System v3 - Municipal Portal Application Controller
   ========================================================================== */

const STORAGE_KEYS = {
  PROPS: "dht_v3_properties",
  USERS: "dht_v3_users",
  SESSION: "dht_v3_session",
  RULES: "dht_v3_tax_rules",
  JURISDICTIONS: "dht_v5_jurisdictions",
  WARDS: "dht_v4_wards",
  GRIEVANCES: "dht_v3_grievances",
  REFUNDS: "dht_v4_refunds",
  NOTIFS: "dht_v4_notifications",
  PUBLIC_NOTICES: "dht_v6_public_notices",
  HELPDESK: "dht_v6_helpdesk_tickets",
  MUTATIONS: "dht_v6_mutations",
  M_NOTICES: "dht_v6_municipal_notices",
  PAY_ATTEMPTS: "dht_v6_payment_attempts",
  MASTERS: "dht_v6_system_masters",
  AUDIT: "dht_v3_audit_logs",
  LANG: "dht_v3_lang",
  A11Y: "dht_v3_a11y",
};

const ROLE_LABELS = {
  super_admin: "Super Administrator",
  municipal_officer: "Municipal Officer",
  tax_inspector: "Tax Inspector",
  cashier: "Cashier",
  citizen: "Citizen / Property Owner",
};

const EXEMPTION_DISCOUNTS = {
  None: 0,
  "Senior Citizen (5%)": 5,
  "Differently Abled (10%)": 10,
  "Rainwater Harvesting (5%)": 5,
};

let useMysqlBackend = false;
let csrfToken = "";
let currentUser = null;
let pendingPasswordSetupUser = null;
let currentLang = localStorage.getItem(STORAGE_KEYS.LANG) || "en";
let taxRules = getDefaultTaxRules();
let jurisdictions = [];
let selectedEngineJurisdictionId = 1;
let properties = [];
let wards = [];
let grievances = [];
let refunds = [];
let taxDemands = [];
let mutations = [];
let municipalNotices = [];
let paymentAttempts = [];
let cashierSummary = null;
let defaultersList = [];
let helpdeskTickets = [];
let systemMasters = [];
let dbNotifications = [];
let auditLogs = [];
let activeDossierPropertyId = null;
let pendingDeleteId = null;
let currentReportRows = { title: "", headers: [], rows: [] };

const TABLE_STATE = {
  properties: { sortKey: "id", sortDir: "asc", page: 1, pageSize: 10 },
  payments: { sortKey: "paymentDateIso", sortDir: "desc", page: 1, pageSize: 10 },
  audit: { sortKey: "created_at", sortDir: "desc", page: 1, pageSize: 10 },
  reports: { sortKey: null, sortDir: "asc", page: 1, pageSize: 10 },
};

function sortByKey(list, sortKey, sortDir, extractor = null) {
  if (!sortKey) return [...list];
  const dir = sortDir === "desc" ? -1 : 1;
  return [...list].sort((a, b) => {
    const va = extractor ? extractor(a, sortKey) : a[sortKey];
    const vb = extractor ? extractor(b, sortKey) : b[sortKey];
    if (typeof va === "number" && typeof vb === "number") {
      return (va - vb) * dir;
    }
    return String(va ?? "").localeCompare(String(vb ?? ""), undefined, { numeric: true, sensitivity: "base" }) * dir;
  });
}

function paginateRows(list, stateObj) {
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / stateObj.pageSize));
  if (stateObj.page > totalPages) stateObj.page = totalPages;
  if (stateObj.page < 1) stateObj.page = 1;
  const start = (stateObj.page - 1) * stateObj.pageSize;
  return {
    slice: list.slice(start, start + stateObj.pageSize),
    totalItems,
    totalPages,
    page: stateObj.page,
    pageSize: stateObj.pageSize,
  };
}

function renderPaginationBar(containerId, tableName, pageInfo, onChange) {
  const bar = document.getElementById(containerId);
  if (!bar) return;
  const sizes = [5, 10, 25, 50];
  const startIdx = pageInfo.totalItems === 0 ? 0 : (pageInfo.page - 1) * pageInfo.pageSize + 1;
  const endIdx = Math.min(pageInfo.totalItems, pageInfo.page * pageInfo.pageSize);

  bar.innerHTML = `
    <div>${startIdx}-${endIdx} / ${pageInfo.totalItems}</div>
    <div class="pagination-controls">
      <label>${escapeHtml(t("rowsPerPage"))}
        <select data-pg-size="${tableName}">
          ${sizes.map((s) => `<option value="${s}" ${s === pageInfo.pageSize ? "selected" : ""}>${s}</option>`).join("")}
        </select>
      </label>
      <button type="button" class="btn btn-sm btn-outline" data-pg-prev="${tableName}" ${pageInfo.page <= 1 ? "disabled" : ""}>${escapeHtml(t("prevPage"))}</button>
      <span>${pageInfo.page} / ${pageInfo.totalPages}</span>
      <button type="button" class="btn btn-sm btn-outline" data-pg-next="${tableName}" ${pageInfo.page >= pageInfo.totalPages ? "disabled" : ""}>${escapeHtml(t("nextPage"))}</button>
    </div>
  `;

  bar.querySelector(`select[data-pg-size="${tableName}"]`).addEventListener("change", (e) => {
    TABLE_STATE[tableName].pageSize = Number(e.target.value);
    TABLE_STATE[tableName].page = 1;
    onChange();
  });
  bar.querySelector(`button[data-pg-prev="${tableName}"]`).addEventListener("click", () => {
    if (TABLE_STATE[tableName].page > 1) {
      TABLE_STATE[tableName].page--;
      onChange();
    }
  });
  bar.querySelector(`button[data-pg-next="${tableName}"]`).addEventListener("click", () => {
    if (TABLE_STATE[tableName].page < pageInfo.totalPages) {
      TABLE_STATE[tableName].page++;
      onChange();
    }
  });
}

function updateSortIndicators(tableName) {
  const st = TABLE_STATE[tableName];
  document.querySelectorAll(`th[data-sort-table="${tableName}"]`).forEach((th) => {
    const ind = th.querySelector(".sort-ind");
    if (!ind) return;
    ind.textContent = th.dataset.sortKey === st.sortKey ? (st.sortDir === "asc" ? "▲" : "▼") : "";
  });
}

// ==========================================================================
// 1. DEFAULT CONFIGURABLE RULES & REALISTIC FICTIONAL DEMO DATA
// ==========================================================================
function getDefaultTaxRules() {
  return {
    municipalityName: "Generic Municipal Corporation (Demo Preset)",
    usageRates: { Residential: 2.5, "Mixed Use": 4.0, Commercial: 6.0, Industrial: 7.5 },
    constructionMultipliers: { RCC: 1.2, "Semi-Pucca": 1.0, Kutcha: 0.7 },
    floorIncrementPct: 15,
    waterCessPct: 12,
    fireCessPct: 5,
    selfOccupiedRebatePct: 10,
    latePenaltyPctPerMonth: 2,
    assessmentDueDate: "2026-06-30",
  };
}

function getDefaultJurisdictions() {
  return [
    {
      id: 1,
      jurisdiction_code: "ULB-GEN-DEMO",
      state_name: "Pan-India (Demo)",
      city_name: "Sample City",
      ulb_name: "Generic Municipal Corporation (Demo Preset)",
      ulb_type: "Demonstration ULB",
      governing_act: "Configurable ULB Demonstration Preset — Not Statutory",
      zones: [
        { zone_code: "CEN", zone_name: "Central Zone", zone_multiplier: 1.0, default_unit_rate: null, guidance_value_per_sqft: null },
        { zone_code: "NTH", zone_name: "North Zone", zone_multiplier: 1.0, default_unit_rate: null, guidance_value_per_sqft: null },
        { zone_code: "STH", zone_name: "South Zone", zone_multiplier: 1.0, default_unit_rate: null, guidance_value_per_sqft: null },
        { zone_code: "EST", zone_name: "East Zone", zone_multiplier: 1.0, default_unit_rate: null, guidance_value_per_sqft: null },
        { zone_code: "WST", zone_name: "West Zone", zone_multiplier: 1.0, default_unit_rate: null, guidance_value_per_sqft: null },
      ],
      versions: [
        {
          id: 1,
          jurisdiction_id: 1,
          version_code: "DEMO-UAV-v1",
          assessment_method: "UAV",
          rule_source_type: "DEMO_PRESET",
          source_citation: "Prototype demonstration parameters only — not official statutory municipal rates",
          assessment_year: "2026-27",
          effective_from: "2026-04-01",
          effective_to: null,
          is_active: 1,
          config: {
            methodology: "UAV",
            uavMonthsFactor: 1,
            taxOnAnnualValuePct: { Residential: 100, "Mixed Use": 100, Commercial: 100, Industrial: 100 },
            usageRates: { Residential: 2.5, "Mixed Use": 4.0, Commercial: 6.0, Industrial: 7.5 },
            constructionMultipliers: { RCC: 1.2, "Semi-Pucca": 1.0, Kutcha: 0.7 },
            floorIncrementPct: 15,
            depreciationPerYearPct: 0,
            maxDepreciationCapPct: 0,
            arvStandardDeductionPct: 0,
            defaultMonthlyRentPerSqFt: 0,
            defaultGuidanceValuePerSqFt: 0,
            selfOccupiedRateFactor: 1.0,
            selfOccupiedRebatePct: 10,
            earlyRebatePct: 0,
            earlyRebateDeadline: "2026-05-31",
            latePenaltyPctPerMonth: 2,
            annualInterestPct: 24,
            maxPenaltyMonths: 12,
            assessmentDueDate: "2026-06-30",
            cesses: [
              { name: "Water & Sanitation Cess", pct: 12 },
              { name: "Street & Fire Cess", pct: 5 },
            ],
          },
        },
      ],
    },
    {
      id: 2,
      jurisdiction_code: "KA-BLR-BBMP",
      state_name: "Karnataka",
      city_name: "Bengaluru",
      ulb_name: "Bruhat Bengaluru Mahanagara Palike (BBMP)",
      ulb_type: "Municipal Corporation",
      governing_act: "BBMP Act, 2020 (Section 144 & 2024 Rules)",
      zones: [
        { zone_code: "ZONE-A", zone_name: "Zone A (Core / Prime Commercial)", zone_multiplier: 1.0, default_unit_rate: 5.0, guidance_value_per_sqft: 12000 },
        { zone_code: "ZONE-B", zone_name: "Zone B (Established Urban)", zone_multiplier: 1.0, default_unit_rate: 4.0, guidance_value_per_sqft: 9000 },
        { zone_code: "ZONE-C", zone_name: "Zone C (Mid-Tier Residential)", zone_multiplier: 1.0, default_unit_rate: 3.6, guidance_value_per_sqft: 7000 },
        { zone_code: "ZONE-D", zone_name: "Zone D (Developing Urban)", zone_multiplier: 1.0, default_unit_rate: 3.2, guidance_value_per_sqft: 5500 },
        { zone_code: "ZONE-E", zone_name: "Zone E (Outer / Peripheral)", zone_multiplier: 1.0, default_unit_rate: 2.4, guidance_value_per_sqft: 4000 },
        { zone_code: "ZONE-F", zone_name: "Zone F (Extended Peripheral)", zone_multiplier: 1.0, default_unit_rate: 2.0, guidance_value_per_sqft: 2800 },
      ],
      versions: [
        {
          id: 2,
          jurisdiction_id: 2,
          version_code: "BBMP-UAV-SAS-REF",
          assessment_method: "UAV",
          rule_source_type: "OFFICIAL_VERIFIED_REF",
          source_citation: "BBMP Act, 2020 Sec. 144 & bbmptax.karnataka.gov.in SAS UAV Schedule (Zones A-F, 10-month GAV, 20%/25% tax, 24% Cess, 5% Early Rebate; verify commercial annexure)",
          assessment_year: "2026-27",
          effective_from: "2026-04-01",
          effective_to: null,
          is_active: 1,
          config: {
            methodology: "UAV",
            uavMonthsFactor: 10,
            taxOnAnnualValuePct: { Residential: 20, "Mixed Use": 22.5, Commercial: 25, Industrial: 25 },
            usageRates: { Residential: 5.0, "Mixed Use": 7.5, Commercial: 10.0, Industrial: 8.0 },
            constructionMultipliers: { RCC: 1.0, "Semi-Pucca": 0.85, Kutcha: 0.6 },
            floorIncrementPct: 0,
            depreciationPerYearPct: 1.5,
            maxDepreciationCapPct: 30,
            arvStandardDeductionPct: 0,
            defaultMonthlyRentPerSqFt: 0,
            defaultGuidanceValuePerSqFt: 7000,
            selfOccupiedRateFactor: 0.5,
            selfOccupiedRebatePct: 0,
            earlyRebatePct: 5,
            earlyRebateDeadline: "2026-05-31",
            latePenaltyPctPerMonth: 1.25,
            annualInterestPct: 15,
            maxPenaltyMonths: 60,
            assessmentDueDate: "2026-06-30",
            cesses: [
              { name: "Health Cess (15%)", pct: 15 },
              { name: "Library Cess (6%)", pct: 6 },
              { name: "Beggary Cess (3%)", pct: 3 },
            ],
          },
        },
        {
          id: 3,
          jurisdiction_id: 2,
          version_code: "BBMP-GV-2024-DRAFT",
          assessment_method: "CV",
          rule_source_type: "DEMO_PRESET",
          source_citation: "BBMP Amendment Act 2024 Guidance-Value Draft Parameters (0.1% Self-Occ / 0.2% Tenanted / 0.5% Commercial) — verify Gazette notification before production use",
          assessment_year: "2026-27",
          effective_from: "2026-04-01",
          effective_to: "2026-04-01",
          is_active: 0,
          config: {
            methodology: "CV",
            uavMonthsFactor: 1,
            taxOnAnnualValuePct: { Residential: 100, "Mixed Use": 100, Commercial: 100, Industrial: 100 },
            usageRates: { Residential: 0.2, "Mixed Use": 0.35, Commercial: 0.5, Industrial: 0.5 },
            constructionMultipliers: { RCC: 1.0, "Semi-Pucca": 0.9, Kutcha: 0.7 },
            floorIncrementPct: 0,
            depreciationPerYearPct: 0.5,
            maxDepreciationCapPct: 20,
            arvStandardDeductionPct: 0,
            defaultMonthlyRentPerSqFt: 0,
            defaultGuidanceValuePerSqFt: 7000,
            selfOccupiedRateFactor: 0.5,
            selfOccupiedRebatePct: 0,
            earlyRebatePct: 5,
            earlyRebateDeadline: "2026-05-31",
            latePenaltyPctPerMonth: 1.25,
            annualInterestPct: 15,
            maxPenaltyMonths: 60,
            assessmentDueDate: "2026-06-30",
            cesses: [
              { name: "Health Cess (15%)", pct: 15 },
              { name: "Library Cess (6%)", pct: 6 },
              { name: "Beggary Cess (3%)", pct: 3 },
            ],
          },
        },
      ],
    },
    {
      id: 3,
      jurisdiction_code: "MH-MUM-BMC",
      state_name: "Maharashtra",
      city_name: "Mumbai",
      ulb_name: "Brihanmumbai Municipal Corporation (Sample Template)",
      ulb_type: "Municipal Corporation",
      governing_act: "Mumbai Municipal Corporation Act, 1888 (Capital Value Methodology)",
      zones: [
        { zone_code: "MUM-ISLAND", zone_name: "Island City (Sample Circle Tier)", zone_multiplier: 1.0, default_unit_rate: null, guidance_value_per_sqft: 28000 },
        { zone_code: "MUM-WEST", zone_name: "Western Suburbs (Sample Circle Tier)", zone_multiplier: 1.0, default_unit_rate: null, guidance_value_per_sqft: 19500 },
        { zone_code: "MUM-EAST", zone_name: "Eastern Suburbs (Sample Circle Tier)", zone_multiplier: 1.0, default_unit_rate: null, guidance_value_per_sqft: 15000 },
      ],
      versions: [
        {
          id: 4,
          jurisdiction_id: 3,
          version_code: "BMC-CV-SAMPLE-v1",
          assessment_method: "CV",
          rule_source_type: "DEMO_PRESET",
          source_citation: "Sample Capital Value (Ready Reckoner) template based on MoHUA/MMC framework — placeholder rates only, not official BMC tariff",
          assessment_year: "2026-27",
          effective_from: "2026-04-01",
          effective_to: null,
          is_active: 1,
          config: {
            methodology: "CV",
            uavMonthsFactor: 1,
            taxOnAnnualValuePct: { Residential: 100, "Mixed Use": 100, Commercial: 100, Industrial: 100 },
            usageRates: { Residential: 0.45, "Mixed Use": 0.85, Commercial: 1.5, Industrial: 1.2 },
            constructionMultipliers: { RCC: 1.0, "Semi-Pucca": 0.85, Kutcha: 0.6 },
            floorIncrementPct: 5,
            depreciationPerYearPct: 0.5,
            maxDepreciationCapPct: 20,
            arvStandardDeductionPct: 0,
            defaultMonthlyRentPerSqFt: 0,
            defaultGuidanceValuePerSqFt: 19500,
            selfOccupiedRateFactor: 1.0,
            selfOccupiedRebatePct: 0,
            earlyRebatePct: 0,
            earlyRebateDeadline: "2026-05-31",
            latePenaltyPctPerMonth: 2,
            annualInterestPct: 24,
            maxPenaltyMonths: 12,
            assessmentDueDate: "2026-06-30",
            cesses: [
              { name: "Civic Services Cess (Sample)", pct: 10 },
              { name: "Street & Education Cess (Sample)", pct: 5 },
            ],
          },
        },
      ],
    },
    {
      id: 4,
      jurisdiction_code: "TN-CHN-GCC",
      state_name: "Tamil Nadu",
      city_name: "Chennai",
      ulb_name: "Greater Chennai Corporation (Sample Template)",
      ulb_type: "Municipal Corporation",
      governing_act: "Chennai City Municipal Corporation Act, 1919 / TN ULB Act (ARV)",
      zones: [
        { zone_code: "CHN-CORE", zone_name: "Chennai Central Circle (Sample)", zone_multiplier: 1.0, default_unit_rate: 18, guidance_value_per_sqft: null },
        { zone_code: "CHN-NORTH", zone_name: "Chennai North Circle (Sample)", zone_multiplier: 0.9, default_unit_rate: 14, guidance_value_per_sqft: null },
        { zone_code: "CHN-SOUTH", zone_name: "Chennai South Circle (Sample)", zone_multiplier: 1.05, default_unit_rate: 16, guidance_value_per_sqft: null },
      ],
      versions: [
        {
          id: 5,
          jurisdiction_id: 4,
          version_code: "GCC-ARV-SAMPLE-v1",
          assessment_method: "ARV",
          rule_source_type: "DEMO_PRESET",
          source_citation: "Sample Annual Rental Value (ARV) template based on MoHUA/TN ULB framework — placeholder rates only, not official Chennai schedule",
          assessment_year: "2026-27",
          effective_from: "2026-04-01",
          effective_to: null,
          is_active: 1,
          config: {
            methodology: "ARV",
            uavMonthsFactor: 12,
            taxOnAnnualValuePct: { Residential: 100, "Mixed Use": 100, Commercial: 100, Industrial: 100 },
            usageRates: { Residential: 12.0, "Mixed Use": 18.0, Commercial: 25.0, Industrial: 22.0 },
            constructionMultipliers: { RCC: 1.0, "Semi-Pucca": 0.9, Kutcha: 0.7 },
            floorIncrementPct: 0,
            depreciationPerYearPct: 0,
            maxDepreciationCapPct: 0,
            arvStandardDeductionPct: 10,
            defaultMonthlyRentPerSqFt: 16,
            defaultGuidanceValuePerSqFt: 0,
            selfOccupiedRateFactor: 0.75,
            selfOccupiedRebatePct: 0,
            earlyRebatePct: 5,
            earlyRebateDeadline: "2026-04-30",
            latePenaltyPctPerMonth: 2,
            annualInterestPct: 24,
            maxPenaltyMonths: 12,
            assessmentDueDate: "2026-06-30",
            cesses: [
              { name: "Library Cess (Sample)", pct: 10 },
              { name: "Drainage Cess (Sample)", pct: 5 },
            ],
          },
        },
      ],
    },
  ];
}

function resolveJurisdictionRule(jurisdictionId, pinnedVersionId = null) {
  const list = (jurisdictions && jurisdictions.length) ? jurisdictions : getDefaultJurisdictions();
  let jur = list.find((j) => Number(j.id) === Number(jurisdictionId));
  if (!jur) jur = list[0];
  const vers = jur.versions || [];
  let ver = pinnedVersionId ? vers.find((v) => Number(v.id) === Number(pinnedVersionId)) : null;
  if (!ver) ver = vers.find((v) => Number(v.is_active) === 1) || vers[0];
  if (!ver) {
    return {
      jur,
      ver: {
        id: 1,
        version_code: "DEMO-UAV-v1",
        assessment_method: "UAV",
        rule_source_type: "DEMO_PRESET",
        source_citation: "Prototype demonstration parameters",
        effective_from: "2026-04-01",
        config: {
          methodology: "UAV",
          uavMonthsFactor: 1,
          taxOnAnnualValuePct: { Residential: 100, "Mixed Use": 100, Commercial: 100, Industrial: 100 },
          usageRates: taxRules.usageRates || { Residential: 2.5, "Mixed Use": 4.0, Commercial: 6.0, Industrial: 7.5 },
          constructionMultipliers: taxRules.constructionMultipliers || { RCC: 1.2, "Semi-Pucca": 1.0, Kutcha: 0.7 },
          floorIncrementPct: taxRules.floorIncrementPct ?? 15,
          depreciationPerYearPct: 0,
          maxDepreciationCapPct: 0,
          arvStandardDeductionPct: 0,
          defaultMonthlyRentPerSqFt: 0,
          defaultGuidanceValuePerSqFt: 0,
          selfOccupiedRateFactor: 1.0,
          selfOccupiedRebatePct: taxRules.selfOccupiedRebatePct ?? 10,
          earlyRebatePct: 0,
          earlyRebateDeadline: "2026-05-31",
          latePenaltyPctPerMonth: taxRules.latePenaltyPctPerMonth ?? 2,
          maxPenaltyMonths: 12,
          assessmentDueDate: taxRules.assessmentDueDate || "2026-06-30",
          cesses: [
            { name: "Water & Sanitation Cess", pct: Number(taxRules.waterCessPct ?? 12) },
            { name: "Street & Fire Cess", pct: Number(taxRules.fireCessPct ?? 5) },
          ],
        },
      },
    };
  }
  return { jur, ver };
}

function calculateTaxBreakdown({
  areaSqFt,
  parkingSqFt = 0,
  propertyType,
  constructionType,
  floors,
  constructionYear = null,
  guidanceValuePerSqFt = null,
  annualRentValue = null,
  ward,
  zone,
  jurisdictionId = 1,
  ruleVersionId = null,
  selfOccupied,
  exemptionCategory,
  dueDate,
  status,
}) {
  const { jur, ver } = resolveJurisdictionRule(jurisdictionId, ruleVersionId);
  const cfg = ver.config || {};
  const method = String(ver.assessment_method || cfg.methodology || "UAV").toUpperCase();

  const area = Math.max(0, Number(areaSqFt) || 0);
  const parkingArea = Math.max(0, Number(parkingSqFt) || 0);
  const floorCount = Math.max(1, Number(floors) || 1);
  let usageRate = Number((cfg.usageRates && cfg.usageRates[propertyType]) || 2.5);
  const constructionMultiplier = Number((cfg.constructionMultipliers && cfg.constructionMultipliers[constructionType]) || 1.0);
  const floorFactor = 1 + (floorCount - 1) * (Number(cfg.floorIncrementPct || 0) / 100);
  const wardObj = (wards || []).find((w) => w.ward_name === ward);
  const wardMultiplier = Number((wardObj && wardObj.ward_multiplier) || 1.0);
  const zoneObj = (jur.zones || []).find((z) => z.zone_name === zone);
  const zoneMultiplier = Number((zoneObj && zoneObj.zone_multiplier) || 1.0);
  const zoneDefaultUnitRate = zoneObj && zoneObj.default_unit_rate != null ? Number(zoneObj.default_unit_rate) : null;
  const zoneGuidanceVal = zoneObj && zoneObj.guidance_value_per_sqft != null ? Number(zoneObj.guidance_value_per_sqft) : null;

  const currentYear = new Date().getFullYear();
  const cYr = Number(constructionYear) || 0;
  const buildingAge = cYr > 1900 && cYr <= currentYear ? Math.max(0, currentYear - cYr) : 0;
  const depPct = Math.min(Number(cfg.maxDepreciationCapPct || 0), buildingAge * Number(cfg.depreciationPerYearPct || 0));

  const selfRateFactor = selfOccupied ? Number(cfg.selfOccupiedRateFactor ?? 1.0) : 1.0;
  const monthsFactor = Math.max(1, Number(cfg.uavMonthsFactor || 1));
  let assessedAnnualValue = 0;
  let depreciationAmount = 0;
  let grossBaseTax = 0;

  if (method === "CV") {
    const gVal = Number(guidanceValuePerSqFt) > 0
      ? Number(guidanceValuePerSqFt)
      : (zoneGuidanceVal > 0 ? zoneGuidanceVal : Number(cfg.defaultGuidanceValuePerSqFt || 5000));
    const capitalVal = area * gVal * constructionMultiplier * floorFactor * wardMultiplier * zoneMultiplier;
    depreciationAmount = capitalVal * (depPct / 100);
    assessedAnnualValue = Math.max(0, capitalVal - depreciationAmount);
    const effRatePct = usageRate * selfRateFactor;
    grossBaseTax = assessedAnnualValue * (effRatePct / 100);
  } else if (method === "ARV") {
    const monthlyRent = zoneDefaultUnitRate > 0 ? zoneDefaultUnitRate : Number(cfg.defaultMonthlyRentPerSqFt || 15);
    const grossRent = Number(annualRentValue) > 0 ? Number(annualRentValue) : (area * monthlyRent * monthsFactor);
    const repairPct = Number(cfg.arvStandardDeductionPct ?? 10);
    depreciationAmount = grossRent * (repairPct / 100);
    assessedAnnualValue = Math.max(0, grossRent - depreciationAmount);
    const effRatePct = usageRate * selfRateFactor;
    grossBaseTax = assessedAnnualValue * (effRatePct / 100) * constructionMultiplier * wardMultiplier * zoneMultiplier;
  } else {
    let unitRate = (propertyType === "Residential" && zoneDefaultUnitRate > 0) ? zoneDefaultUnitRate : usageRate;
    unitRate = unitRate * selfRateFactor;
    const parkingRate = unitRate * 0.5;
    const rawGav = ((area * unitRate) + (parkingArea * parkingRate)) * monthsFactor * constructionMultiplier * floorFactor * wardMultiplier * zoneMultiplier;
    depreciationAmount = rawGav * (depPct / 100);
    assessedAnnualValue = Math.max(0, rawGav - depreciationAmount);
    const taxPct = Number((cfg.taxOnAnnualValuePct && cfg.taxOnAnnualValuePct[propertyType]) ?? 100);
    grossBaseTax = assessedAnnualValue * (taxPct / 100);
    usageRate = unitRate;
  }

  const selfRebate = selfOccupied ? grossBaseTax * (Number(cfg.selfOccupiedRebatePct || 0) / 100) : 0;
  let earlyRebate = 0;
  if (Number(cfg.earlyRebatePct || 0) > 0 && cfg.earlyRebateDeadline) {
    const todayIso = new Date().toISOString().slice(0, 10);
    if (todayIso <= cfg.earlyRebateDeadline) {
      earlyRebate = Math.max(0, grossBaseTax - selfRebate) * (Number(cfg.earlyRebatePct) / 100);
    }
  }
  const exemptionPct = EXEMPTION_DISCOUNTS[exemptionCategory] || 0;
  const exemptionDiscount = Math.max(0, grossBaseTax - selfRebate - earlyRebate) * (exemptionPct / 100);
  const netBaseTax = Math.max(0, grossBaseTax - selfRebate - earlyRebate - exemptionDiscount);

  const cessList = Array.isArray(cfg.cesses) && cfg.cesses.length
    ? cfg.cesses
    : [
        { name: "Water & Sanitation Cess", pct: Number(taxRules.waterCessPct || 12) },
        { name: "Street & Fire Cess", pct: Number(taxRules.fireCessPct || 5) },
      ];
  const cessBreakdown = cessList.map((c) => {
    const pct = Math.max(0, Number(c.pct) || 0);
    return { name: c.name, pct, amount: Math.round(netBaseTax * (pct / 100)) };
  });
  const totalCessRaw = cessBreakdown.reduce((acc, c) => acc + (netBaseTax * (c.pct / 100)), 0);
  const waterCess = cessBreakdown[0] ? cessBreakdown[0].amount : 0;
  const fireCess = Math.round(totalCessRaw) - waterCess;
  const subtotal = netBaseTax + totalCessRaw;

  let penalty = 0;
  const maxPenMonths = Math.max(1, Number(cfg.maxPenaltyMonths || 12));
  const effDueDate = dueDate || cfg.assessmentDueDate || "2026-06-30";
  if (status !== "Paid" && effDueDate) {
    const due = new Date(effDueDate + "T00:00:00");
    const today = new Date();
    if (today > due) {
      const monthsLate = Math.max(
        1,
        (today.getFullYear() - due.getFullYear()) * 12 + (today.getMonth() - due.getMonth())
      );
      penalty = subtotal * ((Number(cfg.latePenaltyPctPerMonth || 2) / 100) * Math.min(monthsLate, maxPenMonths));
    }
  }

  return {
    jurisdictionId: jur.id,
    jurisdictionCode: jur.jurisdiction_code,
    jurisdictionName: jur.ulb_name,
    stateName: jur.state_name,
    ruleVersionId: ver.id,
    versionCode: ver.version_code,
    assessmentMethod: method,
    ruleSourceType: ver.rule_source_type,
    sourceCitation: ver.source_citation,
    effectiveFrom: ver.effective_from,
    usageRate: Number(usageRate.toFixed(2)),
    constructionMultiplier,
    wardMultiplier,
    zoneMultiplier,
    floorFactor: Number(floorFactor.toFixed(2)),
    assessedAnnualValue: Math.round(assessedAnnualValue),
    depreciationAmount: Math.round(depreciationAmount),
    grossBaseTax: Math.round(grossBaseTax),
    rebate: Math.round(selfRebate),
    earlyRebate: Math.round(earlyRebate),
    exemptionDiscount: Math.round(exemptionDiscount),
    netBaseTax: Math.round(netBaseTax),
    cessBreakdown,
    totalCess: Math.round(totalCessRaw),
    waterCess,
    fireCess,
    penalty: Math.round(penalty),
    totalTax: Math.round(subtotal + penalty),
  };
}

function createInitialSampleProperties() {
  const samples = [
    {
      id: "HTX-2026-101",
      ownerName: "Preamkumar",
      phone: "9876543210",
      email: "preamkumar@example.com",
      ward: "Ward 1 - Central",
      zone: "Central Zone",
      assessmentYear: "2026-27",
      address: "14, Gandhi Nagar Main Road",
      propertyType: "Residential",
      propertyUsage: "Self-Occupied",
      constructionType: "RCC",
      areaSqFt: 1200,
      floors: 2,
      selfOccupied: true,
      exemptionCategory: "None",
      propertyStatus: "Active",
      status: "Paid",
      dueDate: "2026-06-30",
      registeredAt: "2026-04-02",
      receiptNo: "RCPT-2026-8401",
      transactionId: "TXN-SBX-20260412-8401",
      paymentMethod: "UPI Sandbox (PhonePe / GPay / BHIM)",
      paymentDate: "12 Apr 2026, 10:30 AM",
      paymentDateIso: "2026-04-12",
      remarks: "Annual settlement",
      collectedBy: "Self-Service Portal",
      ownershipHistory: [],
      documents: [{ doc_type: "Sale / Ownership Deed", file_name: "HTX101_Deed.pdf", uploaded_by: "system", uploaded_at: "2026-04-02" }],
      assessmentHistory: [],
      payments: [],
    },
    {
      id: "HTX-2026-102",
      ownerName: "Gowthami",
      phone: "9845012345",
      email: "gowthami@example.com",
      ward: "Ward 2 - North",
      zone: "North Zone",
      assessmentYear: "2026-27",
      address: "22B, Lake View Colony",
      propertyType: "Commercial",
      propertyUsage: "Commercial Retail",
      constructionType: "RCC",
      areaSqFt: 1800,
      floors: 1,
      selfOccupied: false,
      exemptionCategory: "None",
      propertyStatus: "Active",
      status: "Overdue",
      dueDate: "2026-06-30",
      registeredAt: "2026-04-05",
      receiptNo: null,
      transactionId: null,
      paymentMethod: null,
      paymentDate: null,
      paymentDateIso: null,
      remarks: "",
      ownershipHistory: [],
      documents: [],
      assessmentHistory: [],
      payments: [],
    },
    {
      id: "HTX-2026-103",
      ownerName: "Mohammed Imran",
      phone: "9912345678",
      email: "imran@example.com",
      ward: "Ward 3 - South",
      zone: "South Zone",
      assessmentYear: "2026-27",
      address: "8/42, Market Cross Street",
      propertyType: "Mixed Use",
      propertyUsage: "Rented / Tenanted",
      constructionType: "Semi-Pucca",
      areaSqFt: 1500,
      floors: 2,
      selfOccupied: true,
      exemptionCategory: "None",
      propertyStatus: "Active",
      status: "Paid",
      dueDate: "2026-06-30",
      registeredAt: "2026-04-08",
      receiptNo: "RCPT-2026-8402",
      transactionId: "TXN-SBX-20260503-8402",
      paymentMethod: "Net Banking Sandbox",
      paymentDate: "03 May 2026, 03:15 PM",
      paymentDateIso: "2026-05-03",
      remarks: "Verified online payment",
      collectedBy: "Self-Service Portal",
      ownershipHistory: [],
      documents: [],
      assessmentHistory: [],
      payments: [],
    },
    {
      id: "HTX-2026-104",
      ownerName: "Lakshmi Devi",
      phone: "9700112233",
      email: "lakshmi@example.com",
      ward: "Ward 4 - East",
      zone: "East Zone",
      assessmentYear: "2026-27",
      address: "Plot 9, Temple Avenue",
      propertyType: "Residential",
      propertyUsage: "Self-Occupied",
      constructionType: "Semi-Pucca",
      areaSqFt: 900,
      floors: 1,
      selfOccupied: true,
      exemptionCategory: "Senior Citizen (5%)",
      propertyStatus: "Active",
      status: "Pending",
      dueDate: "2026-12-31",
      registeredAt: "2026-05-11",
      receiptNo: null,
      transactionId: null,
      paymentMethod: null,
      paymentDate: null,
      paymentDateIso: null,
      remarks: "",
      ownershipHistory: [],
      documents: [],
      assessmentHistory: [],
      payments: [],
    },
    {
      id: "HTX-2026-105",
      ownerName: "Vikram Enterprises",
      phone: "9611223344",
      email: "vikram@example.com",
      ward: "Ward 5 - West",
      zone: "West Zone",
      assessmentYear: "2026-27",
      address: "Industrial Estate Phase II, Unit 5",
      propertyType: "Industrial",
      propertyUsage: "Warehouse / Factory",
      constructionType: "RCC",
      areaSqFt: 2500,
      floors: 1,
      selfOccupied: false,
      exemptionCategory: "None",
      propertyStatus: "Active",
      status: "Overdue",
      dueDate: "2026-06-30",
      registeredAt: "2026-04-14",
      receiptNo: null,
      transactionId: null,
      paymentMethod: null,
      paymentDate: null,
      paymentDateIso: null,
      remarks: "",
      ownershipHistory: [],
      documents: [],
      assessmentHistory: [],
      payments: [],
    },
  ];

  return samples.map((p) => {
    const tax = calculateTaxBreakdown(p);
    const payments =
      p.status === "Paid"
        ? [{
            receipt_no: p.receiptNo,
            transaction_id: p.transactionId,
            assessment_year: p.assessmentYear,
            amount: tax.totalTax,
            payment_method: p.paymentMethod,
            gateway_mode: "sandbox",
            paid_at: p.paymentDateIso,
          }]
        : [];
    return {
      ...p,
      tax,
      payments,
      assessmentHistory: [{
        assessment_year: p.assessmentYear,
        assessed_amount: tax.totalTax,
        rebate_amount: tax.rebate + tax.exemptionDiscount,
        penalty_amount: tax.penalty,
        assessed_by: "system",
        assessed_at: p.registeredAt,
      }],
    };
  });
}

function createInitialGrievances() {
  return [
    {
      application_no: "APP-2026-301",
      property_code: "HTX-2026-102",
      applicant_name: "Gowthami",
      request_type: "Tax Correction Request",
      subject: "Verify built-up area measurement",
      description: "Requesting Tax Inspector re-measurement of ground floor commercial area from 1800 sq.ft to 1650 sq.ft.",
      status: "Under Review",
      officer_remarks: "Assigned to Ward 2 Tax Inspector",
      created_at: "2026-05-18",
    },
  ];
}

// ==========================================================================
// 2. INFRASTRUCTURE HELPERS (API, Loading, Storage, Sanitization, A11y)
// ==========================================================================
function setLoading(isLoading) {
  document.getElementById("loadingBar").classList.toggle("hidden", !isLoading);
}

async function callApi(action, payload = null, queryParams = null) {
  setLoading(true);
  try {
    const apiUrl = (window.APP_CONFIG && window.APP_CONFIG.API_URL) || "../backend/api.php";
    const headers = { "Content-Type": "application/json" };
    if (payload && csrfToken) {
      headers["X-CSRF-Token"] = csrfToken;
    }
    const options = {
      method: payload ? "POST" : "GET",
      headers,
      credentials: "include",
    };
    if (payload) options.body = JSON.stringify(payload);
    let url = `${apiUrl}?action=${encodeURIComponent(action)}`;
    if (queryParams && typeof queryParams === "object") {
      Object.entries(queryParams).forEach(([k, v]) => {
        url += `&${encodeURIComponent(k)}=${encodeURIComponent(v)}`;
      });
    }
    const resp = await fetch(url, options);
    const rawText = await resp.text();
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      throw new Error(`Server returned an invalid response (HTTP ${resp.status}). Verify Apache & MySQL are running.`);
    }
    if (data && data.csrfToken) {
      csrfToken = data.csrfToken;
    }
    if (!resp.ok || !data || !data.ok) {
      throw new Error((data && data.error) || `Request failed (HTTP ${resp.status})`);
    }
    return data;
  } finally {
    setLoading(false);
  }
}

async function detectBackend() {
  if (window.location.protocol === "file:") {
    useMysqlBackend = false;
    updateDbStatusPills(false);
    return;
  }
  try {
    const res = await callApi("health");
    useMysqlBackend = Boolean(res && res.ok);
  } catch {
    useMysqlBackend = false;
  }
  updateDbStatusPills(useMysqlBackend);
}

function updateDbStatusPills(isMysql) {
  const text = t(isMysql ? "dbConnected" : "dbOffline");
  ["dbStatusAuth", "dbStatusApp", "dbStatusPublic"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("mysql-live", isMysql);
  });
}

function translateStatusLabel(status) {
  const map = {
    Paid: "paidStatus",
    Pending: "pendingStatus",
    Overdue: "overdueStatus",
    Active: "statusActive",
    "Pending Verification": "statusPendingVerification",
    "Under Appeal": "statusUnderAppeal",
    Rejected: "statusRejected",
    Archived: "statusArchived",
    Reconciled: "reconReconciled",
    Discrepancy: "reconDiscrepancy",
  };
  return map[status] ? t(map[status]) : status;
}

function formatINR(amount) {
  return "₹" + Number(amount || 0).toLocaleString("en-IN");
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text == null ? "" : String(text);
  return div.innerHTML;
}

let pubToastTimer = null;
function showToast(message, type = "info") {
  const isPublic = !document.getElementById("publicPortalShell").classList.contains("hidden");
  const toast = document.getElementById(isPublic ? "pubToast" : "toast");
  if (!toast) return;
  toast.textContent = message;
  toast.className = `toast ${type}`;
  clearTimeout(toastTimer);
  clearTimeout(pubToastTimer);
  const timer = setTimeout(() => toast.classList.add("hidden"), 4200);
  if (isPublic) pubToastTimer = timer;
  else toastTimer = timer;
}

function showAuthError(msg) {
  const box = document.getElementById("authAlert");
  const okBox = document.getElementById("authSuccess");
  if (okBox) okBox.classList.add("hidden");
  if (!msg) {
    box.classList.add("hidden");
    box.textContent = "";
    return;
  }
  box.textContent = msg;
  box.classList.remove("hidden");
}

function showAuthSuccess(msg) {
  const box = document.getElementById("authSuccess");
  const errBox = document.getElementById("authAlert");
  if (errBox) errBox.classList.add("hidden");
  if (!msg) {
    box.classList.add("hidden");
    box.textContent = "";
    return;
  }
  box.textContent = msg;
  box.classList.remove("hidden");
}

function loadJsonStorage(key, fallbackFactory) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      const val = fallbackFactory();
      localStorage.setItem(key, JSON.stringify(val));
      return val;
    }
    return JSON.parse(raw);
  } catch {
    return fallbackFactory();
  }
}

function saveJsonStorage(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function appendLocalAudit(actionType, entityType, entityId, summary) {
  const logs = loadJsonStorage(STORAGE_KEYS.AUDIT, () => []);
  logs.unshift({
    id: logs.length + 1,
    actor_username: currentUser ? currentUser.username : "system",
    actor_role: currentUser ? currentUser.role : "system",
    action_type: actionType,
    entity_type: entityType,
    entity_id: String(entityId),
    summary,
    created_at: new Date().toLocaleString("en-IN"),
  });
  saveJsonStorage(STORAGE_KEYS.AUDIT, logs.slice(0, 250));
}

// Accessibility (Font scale + High Contrast)
function initAccessibility() {
  const saved = loadJsonStorage(STORAGE_KEYS.A11Y, () => ({ scale: 1, contrast: false }));
  const applyA11y = (state) => {
    document.documentElement.style.setProperty("--font-scale", String(state.scale));
    document.body.classList.toggle("high-contrast", Boolean(state.contrast));
    saveJsonStorage(STORAGE_KEYS.A11Y, state);
  };
  applyA11y(saved);

  document.getElementById("fontIncBtn").addEventListener("click", () => {
    saved.scale = Math.min(1.25, Number((saved.scale + 0.08).toFixed(2)));
    applyA11y(saved);
  });
  document.getElementById("fontDecBtn").addEventListener("click", () => {
    saved.scale = Math.max(0.85, Number((saved.scale - 0.08).toFixed(2)));
    applyA11y(saved);
  });
  document.getElementById("fontResetBtn").addEventListener("click", () => {
    saved.scale = 1;
    applyA11y(saved);
  });
  document.getElementById("contrastToggleBtn").addEventListener("click", () => {
    saved.contrast = !saved.contrast;
    applyA11y(saved);
  });
}

// ==========================================================================
// 3. MULTILINGUAL (English, Kannada, Hindi)
// ==========================================================================
function t(key) {
  const dict = (window.TRANSLATIONS && window.TRANSLATIONS[currentLang]) || window.TRANSLATIONS.en;
  return dict[key] || window.TRANSLATIONS.en[key] || key;
}

function applyLanguage(langCode) {
  if (!window.TRANSLATIONS[langCode]) langCode = "en";
  currentLang = langCode;
  localStorage.setItem(STORAGE_KEYS.LANG, langCode);

  const select = document.getElementById("globalLangSelect");
  if (select) select.value = langCode;

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.getAttribute("data-i18n"));
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.getAttribute("data-i18n-placeholder"));
  });

  updateDbStatusPills(useMysqlBackend);
  renderPublicDashboardSections();
  if (currentUser) refreshAllViews();
}

function populateLanguageSelector() {
  const sel = document.getElementById("globalLangSelect");
  if (!sel) return;
  sel.innerHTML = (window.SUPPORTED_LANGUAGES || [])
    .map((l) => `<option value="${escapeHtml(l.code)}">${escapeHtml(l.label)}</option>`)
    .join("");
  sel.value = currentLang;
  sel.addEventListener("change", (e) => applyLanguage(e.target.value));
}

// ==========================================================================
// 4. PASSWORD-FIRST AUTH, RBAC & GOOGLE ACCOUNT LINKING
// ==========================================================================
function showAuthPanel(panel) {
  document.getElementById("loginForm").classList.toggle("hidden", panel !== "login");
  document.getElementById("registerForm").classList.toggle("hidden", panel !== "register");
  document.getElementById("setPasswordForm").classList.toggle("hidden", panel !== "setPassword");
  document.getElementById("showLoginTab").classList.toggle("active", panel === "login");
  document.getElementById("showRegisterTab").classList.toggle("active", panel === "register");
}

function getLocalUsers() {
  return loadJsonStorage(STORAGE_KEYS.USERS, () => []);
}

function hasRole(roles) {
  return currentUser && roles.includes(currentUser.role);
}

function filterPropertiesForCurrentUser(list) {
  if (!currentUser) return list;
  if (currentUser.role === "tax_inspector") {
    const assigned = wards.filter((w) => String(w.assigned_inspector_id) === String(currentUser.id)).map((w) => w.ward_name);
    return assigned.length > 0 ? list.filter((p) => assigned.includes(p.ward)) : list;
  }
  if (currentUser.role !== "citizen") return list;
  return list.filter((p) => {
    if (p.ownerUserId && p.ownerUserId === currentUser.id) return true;
    if (currentUser.email && p.email && p.email.toLowerCase() === currentUser.email.toLowerCase()) return true;
    if (currentUser.phone && p.phone && p.phone === currentUser.phone) return true;
    return false;
  });
}

function applyRolePermissionsUI() {
  const isStaff = hasRole(["super_admin", "municipal_officer", "tax_inspector", "cashier"]);
  const isAdmin = hasRole(["super_admin", "municipal_officer"]);
  const canEditRules = hasRole(["super_admin", "municipal_officer"]);
  const canCreateOrEditProps = hasRole(["super_admin", "municipal_officer", "tax_inspector", "citizen"]);

  document.querySelectorAll(".staff-only").forEach((el) => el.classList.toggle("hidden", !isStaff));
  document.querySelectorAll(".admin-only").forEach((el) => el.classList.toggle("hidden", !isAdmin));

  document.getElementById("quickAddBtn").classList.toggle("hidden", !canCreateOrEditProps);
  document.getElementById("togglePropertyFormBtn").classList.toggle("hidden", !canCreateOrEditProps);
  document.getElementById("saveTaxRulesBtn").classList.toggle("hidden", !canEditRules);

  document.querySelectorAll("#taxRulesForm input, #taxRulesForm select").forEach((inp) => {
    inp.disabled = !canEditRules;
  });
  const addJurBtn = document.getElementById("addJurisdictionToggleBtn");
  if (addJurBtn) addJurBtn.classList.toggle("hidden", !canEditRules);
  const propStatusEl = document.getElementById("propertyStatus");
  if (propStatusEl) {
    propStatusEl.disabled = hasRole(["citizen"]);
  }
}

async function enterPortal(user) {
  if (!user || user.hasPassword === false) {
    pendingPasswordSetupUser = user;
    document.getElementById("setPasswordNotice").textContent =
      `Welcome ${user.fullName || user.email || user.username}! Set a password (min 6 chars) before entering.`;
    showAuthPanel("setPassword");
    return;
  }

  currentUser = user;
  if (!useMysqlBackend) saveJsonStorage(STORAGE_KEYS.SESSION, user);

  const pubShell = document.getElementById("publicPortalShell");
  if (pubShell) pubShell.classList.add("hidden");
  document.getElementById("authScreen").classList.add("hidden");
  document.getElementById("appScreen").classList.remove("hidden");

  const displayName = user.fullName || user.username;
  document.getElementById("userDisplayName").textContent = displayName;
  document.getElementById("userAvatar").textContent = displayName.charAt(0).toUpperCase();
  document.getElementById("userRoleBadge").textContent = ROLE_LABELS[user.role] || user.role;
  document.getElementById("linkGoogleBtn").textContent = user.googleLinked ? "Google Linked ✓" : "Link Google";

  applyRolePermissionsUI();
  await loadPortalData();
  switchTab("dashboard");
}

function exitPortal() {
  currentUser = null;
  pendingPasswordSetupUser = null;
  localStorage.removeItem(STORAGE_KEYS.SESSION);
  document.getElementById("appScreen").classList.add("hidden");
  document.getElementById("authScreen").classList.add("hidden");
  const pubShell = document.getElementById("publicPortalShell");
  if (pubShell) pubShell.classList.remove("hidden");
  document.getElementById("loginPassword").value = "";
  showAuthError("");
  showAuthSuccess("");
  showAuthPanel("login");
  loadPublicOverview();
}

function openAuthGate(mode = "citizen") {
  const pubShell = document.getElementById("publicPortalShell");
  if (pubShell) pubShell.classList.add("hidden");
  document.getElementById("appScreen").classList.add("hidden");
  document.getElementById("authScreen").classList.remove("hidden");
  const badge = document.getElementById("authPortalContextBadge");
  if (badge) {
    badge.textContent = mode === "officer" ? "Municipal Officer & Staff Portal" : "Citizen & Property Owner Portal";
  }
  showAuthError("");
  showAuthSuccess("");
  showAuthPanel("login");
  if (!useMysqlBackend && getLocalUsers().length === 0) {
    showAuthPanel("register");
    showAuthSuccess("First-time setup: Create the Super Administrator account and set your password first.");
  }
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  showAuthError("");
  showAuthSuccess("");
  const username = document.getElementById("loginUsername").value.trim();
  const password = document.getElementById("loginPassword").value;

  if (!username || !password) {
    showAuthError("Username and password are required.");
    return;
  }

  if (useMysqlBackend) {
    try {
      const res = await callApi("login", { username, password });
      await enterPortal(res.user);
      return;
    } catch (err) {
      showAuthError(err.message);
      return;
    }
  }

  const users = getLocalUsers();
  if (users.length === 0) {
    showAuthError("No account found yet. Create an account and set your password first.");
    showAuthPanel("register");
    return;
  }

  const found = users.find(
    (u) =>
      (u.username === username || (u.email && u.email === username)) &&
      Boolean(u.password) &&
      u.password === password
  );
  if (!found) {
    showAuthError("Invalid username or password.");
    return;
  }
  if (found.isActive === false) {
    showAuthError("This account has been deactivated by an administrator.");
    return;
  }
  appendLocalAudit("LOGIN", "user", found.username, "Signed in with password");
  await enterPortal({ ...found, hasPassword: true });
}

async function handleRegisterSubmit(event) {
  event.preventDefault();
  showAuthError("");
  showAuthSuccess("");

  const fullName = document.getElementById("regFullName").value.trim();
  const username = document.getElementById("regUsername").value.trim();
  const phone = document.getElementById("regPhone").value.trim();
  const email = document.getElementById("regEmail").value.trim();
  const password = document.getElementById("regPassword").value;
  const confirmPassword = document.getElementById("regConfirmPassword").value;
  const requestedRole = document.getElementById("regRole").value;

  if (password.length < 6) {
    showAuthError("Password must be at least 6 characters.");
    return;
  }
  if (password !== confirmPassword) {
    showAuthError("Passwords do not match.");
    return;
  }

  if (useMysqlBackend) {
    try {
      await callApi("register", { fullName, username, phone, email, password });
      document.getElementById("registerForm").reset();
      document.getElementById("loginUsername").value = username;
      showAuthPanel("login");
      showAuthSuccess("Account created & password set! Please sign in with your password.");
      return;
    } catch (err) {
      showAuthError(err.message);
      return;
    }
  }

  const users = getLocalUsers();
  if (users.some((u) => u.username === username || (email && u.email === email))) {
    showAuthError("Username or email already exists.");
    return;
  }

  // First registered account becomes super_admin; subsequent self-registrations are citizen
  const assignedRole = users.length === 0 ? "super_admin" : "citizen";
  const newUser = {
    id: users.length + 1,
    username,
    fullName,
    phone,
    email: email || `${username}@example.com`,
    password,
    hasPassword: true,
    googleLinked: false,
    authProvider: "local",
    role: assignedRole,
    isActive: true,
  };
  users.push(newUser);
  saveJsonStorage(STORAGE_KEYS.USERS, users);

  document.getElementById("registerForm").reset();
  document.getElementById("loginUsername").value = username;
  showAuthPanel("login");
  showAuthSuccess(`Account created as ${ROLE_LABELS[assignedRole]}! Please sign in with your password.`);
}

async function handleSetPasswordSubmit(event) {
  event.preventDefault();
  showAuthError("");
  const pwd = document.getElementById("newAccountPassword").value;
  const confirmPwd = document.getElementById("confirmAccountPassword").value;
  if (pwd.length < 6 || pwd !== confirmPwd) {
    showAuthError("Passwords must match and be at least 6 characters.");
    return;
  }
  if (!pendingPasswordSetupUser) {
    showAuthPanel("login");
    return;
  }

  if (useMysqlBackend) {
    try {
      const res = await callApi("set_password", { password: pwd });
      pendingPasswordSetupUser = null;
      await enterPortal(res.user);
      return;
    } catch (err) {
      showAuthError(err.message);
      return;
    }
  }

  const users = getLocalUsers();
  const idx = users.findIndex((u) => u.username === pendingPasswordSetupUser.username);
  const updated = { ...pendingPasswordSetupUser, password: pwd, hasPassword: true };
  if (idx !== -1) users[idx] = updated;
  else users.push(updated);
  saveJsonStorage(STORAGE_KEYS.USERS, users);
  pendingPasswordSetupUser = null;
  await enterPortal(updated);
}

function initGoogleSignIn() {
  const clientId = window.APP_CONFIG && window.APP_CONFIG.GOOGLE_CLIENT_ID;
  const fallbackBtn = document.getElementById("googleSignInBtn");
  const slot = document.getElementById("googleBtnContainer");
  if (clientId && window.google && window.google.accounts && window.google.accounts.id) {
    window.google.accounts.id.initialize({ client_id: clientId, callback: handleRealGoogleCredential });
    window.google.accounts.id.renderButton(slot, { theme: "outline", size: "large", width: 340 });
    fallbackBtn.classList.add("hidden");
  }
}

async function handleRealGoogleCredential(response) {
  const idToken = response.credential;
  if (useMysqlBackend) {
    try {
      const res = await callApi("google_login", { idToken });
      await enterPortal(res.user);
    } catch (err) {
      showAuthError(err.message);
    }
    return;
  }
  try {
    const payload = JSON.parse(atob(idToken.split(".")[1]));
    completeLocalGoogleLogin(payload.email, payload.name);
  } catch {
    showAuthError("Could not read Google credential.");
  }
}

function handleGoogleButtonFallback() {
  const clientId = window.APP_CONFIG && window.APP_CONFIG.GOOGLE_CLIENT_ID;
  if (clientId) {
    showAuthError("Google Sign-In requires running on http://localhost or https:// with a valid Client ID.");
    return;
  }
  const email = prompt(
    "Google OAuth Client ID is not configured in config.js.\nEnter your Gmail address to preview Google login (password setup will still be required):"
  );
  if (!email || !email.includes("@")) return;
  completeLocalGoogleLogin(email.trim(), email.split("@")[0]);
}

function completeLocalGoogleLogin(email, name) {
  const users = getLocalUsers();
  let user = users.find((u) => u.email && u.email.toLowerCase() === email.toLowerCase());
  if (!user) {
    user = {
      id: users.length + 1,
      username: email.split("@")[0],
      fullName: name || email.split("@")[0],
      email,
      phone: "",
      password: "",
      hasPassword: false,
      googleLinked: true,
      authProvider: "google",
      role: users.length === 0 ? "super_admin" : "citizen",
      isActive: true,
    };
    users.push(user);
  } else {
    user.googleLinked = true;
  }
  saveJsonStorage(STORAGE_KEYS.USERS, users);
  enterPortal({ ...user, hasPassword: Boolean(user.password) });
}

async function handleGoogleLinkSubmit(event) {
  event.preventDefault();
  const email = document.getElementById("googleLinkEmailInput").value.trim();
  if (!email) return;

  if (useMysqlBackend) {
    try {
      const res = await callApi("link_google", { email });
      currentUser = res.user;
      document.getElementById("linkGoogleBtn").textContent = "Google Linked ✓";
      document.getElementById("googleLinkModal").classList.add("hidden");
      showToast(`Google account (${email}) linked in MySQL.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  currentUser.email = email;
  currentUser.googleLinked = true;
  const users = getLocalUsers();
  const idx = users.findIndex((u) => u.username === currentUser.username);
  if (idx !== -1) {
    users[idx].email = email;
    users[idx].googleLinked = true;
    saveJsonStorage(STORAGE_KEYS.USERS, users);
  }
  saveJsonStorage(STORAGE_KEYS.SESSION, currentUser);
  document.getElementById("linkGoogleBtn").textContent = "Google Linked ✓";
  document.getElementById("googleLinkModal").classList.add("hidden");
  appendLocalAudit("LINK_GOOGLE", "user", currentUser.username, `Linked Google email ${email}`);
  showToast(`Google account (${email}) linked.`, "success");
}

// ==========================================================================
// 5. DATA LOADING & NAVIGATION
// ==========================================================================
function getDefaultWards() {
  return [
    { id: 1, jurisdiction_id: 1, ward_code: "W01", ward_name: "Ward 1 - Central", zone: "Central Zone", ward_multiplier: 1.0, assigned_inspector_id: null, inspector_username: null },
    { id: 2, jurisdiction_id: 1, ward_code: "W02", ward_name: "Ward 2 - North", zone: "North Zone", ward_multiplier: 1.0, assigned_inspector_id: null, inspector_username: null },
    { id: 3, jurisdiction_id: 1, ward_code: "W03", ward_name: "Ward 3 - South", zone: "South Zone", ward_multiplier: 1.0, assigned_inspector_id: null, inspector_username: null },
    { id: 4, jurisdiction_id: 1, ward_code: "W04", ward_name: "Ward 4 - East", zone: "East Zone", ward_multiplier: 1.0, assigned_inspector_id: null, inspector_username: null },
    { id: 5, jurisdiction_id: 1, ward_code: "W05", ward_name: "Ward 5 - West", zone: "West Zone", ward_multiplier: 1.0, assigned_inspector_id: null, inspector_username: null },
    { id: 6, jurisdiction_id: 2, ward_code: "BLR-W112", ward_name: "Ward 112 - Domlur (BBMP)", zone: "Zone B (Established Urban)", ward_multiplier: 1.0, assigned_inspector_id: null, inspector_username: null },
    { id: 7, jurisdiction_id: 2, ward_code: "BLR-W150", ward_name: "Ward 150 - Bellandur (BBMP)", zone: "Zone C (Mid-Tier Residential)", ward_multiplier: 1.0, assigned_inspector_id: null, inspector_username: null },
    { id: 8, jurisdiction_id: 3, ward_code: "MUM-A", ward_name: "A Ward - Colaba / Fort (BMC)", zone: "Island City (Sample Circle Tier)", ward_multiplier: 1.0, assigned_inspector_id: null, inspector_username: null },
    { id: 9, jurisdiction_id: 3, ward_code: "MUM-KW", ward_name: "K/West Ward - Andheri West (BMC)", zone: "Western Suburbs (Sample Circle Tier)", ward_multiplier: 1.0, assigned_inspector_id: null, inspector_username: null },
    { id: 10, jurisdiction_id: 4, ward_code: "CHN-121", ward_name: "Division 121 - Mylapore (GCC)", zone: "Chennai Central Circle (Sample)", ward_multiplier: 1.0, assigned_inspector_id: null, inspector_username: null },
  ];
}

function addLocalNotification(userId, roleTarget, propertyCode, category, message) {
  const list = loadJsonStorage(STORAGE_KEYS.NOTIFS, () => []);
  list.unshift({
    id: Date.now() + Math.floor(Math.random() * 100),
    user_id: userId || null,
    role_target: roleTarget || null,
    property_code: propertyCode || null,
    category,
    message,
    is_read: 0,
    created_at: new Date().toLocaleString("en-IN"),
  });
  saveJsonStorage(STORAGE_KEYS.NOTIFS, list.slice(0, 60));
}

async function loadPortalData() {
  if (useMysqlBackend) {
    try {
      const [rulesRes, jursRes, wardsRes, propsRes, grvRes, rfdRes, notifRes, dmdRes, mutRes, mnRes] = await Promise.all([
        callApi("get_tax_rules"),
        callApi("list_jurisdictions"),
        callApi("list_wards"),
        callApi("list_properties"),
        callApi("list_grievances"),
        callApi("list_refunds"),
        callApi("list_notifications"),
        callApi("list_tax_demands"),
        callApi("list_mutations"),
        callApi("list_municipal_notices"),
      ]);
      taxRules = rulesRes.rules || getDefaultTaxRules();
      jurisdictions = (jursRes && jursRes.jurisdictions && jursRes.jurisdictions.length) ? jursRes.jurisdictions : getDefaultJurisdictions();
      wards = wardsRes.wards || getDefaultWards();
      properties = propsRes.properties || [];
      grievances = grvRes.grievances || [];
      refunds = rfdRes.refunds || [];
      taxDemands = dmdRes.demands || [];
      mutations = mutRes.mutations || [];
      municipalNotices = mnRes.notices || [];
      dbNotifications = notifRes.notifications || [];

      if (hasRole(["super_admin", "municipal_officer", "tax_inspector", "cashier"])) {
        const [auditRes, defRes] = await Promise.all([
          callApi("list_audit_logs"),
          callApi("list_defaulters"),
        ]);
        auditLogs = auditRes.logs || [];
        defaultersList = defRes.defaulters || [];
      } else {
        defaultersList = [];
      }
      if (hasRole(["super_admin", "municipal_officer", "cashier"])) {
        const [attRes, cSumRes, tktRes] = await Promise.all([
          callApi("list_payment_attempts"),
          callApi("get_cashier_summary"),
          callApi("list_helpdesk_tickets"),
        ]);
        paymentAttempts = attRes.attempts || [];
        cashierSummary = cSumRes.summary || null;
        helpdeskTickets = tktRes.tickets || [];
      } else {
        paymentAttempts = [];
        cashierSummary = null;
        helpdeskTickets = [];
      }
      if (hasRole(["super_admin", "municipal_officer"])) {
        await renderAdminUsersTable();
        renderAdminWardsTable();
        const mRes = await callApi("list_system_masters");
        systemMasters = mRes.masters || [];
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  } else {
    taxRules = loadJsonStorage(STORAGE_KEYS.RULES, getDefaultTaxRules);
    jurisdictions = loadJsonStorage(STORAGE_KEYS.JURISDICTIONS, getDefaultJurisdictions);
    wards = loadJsonStorage(STORAGE_KEYS.WARDS, getDefaultWards);
    const allProps = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
    properties = filterPropertiesForCurrentUser(allProps);
    const allGrv = loadJsonStorage(STORAGE_KEYS.GRIEVANCES, createInitialGrievances);
    grievances = currentUser.role === "citizen"
      ? allGrv.filter((g) => g.applicant_name === currentUser.fullName || properties.some((p) => p.id === g.property_code))
      : allGrv;
    const allRfd = loadJsonStorage(STORAGE_KEYS.REFUNDS, () => []);
    refunds = currentUser.role === "citizen"
      ? allRfd.filter((r) => r.requested_by_username === currentUser.username || properties.some((p) => p.id === r.property_code))
      : allRfd;
    taxDemands = properties.map((p) => ({
      demand_no: `DMD-${p.assessmentYear}-${p.id}`,
      property_code: p.id,
      ulb_name: p.jurisdictionName || taxRules.municipalityName,
      assessment_year: p.assessmentYear,
      version_code: p.versionCode || (p.tax && p.tax.versionCode) || "DEMO-UAV-v1",
      assessment_method: p.assessmentMethod || (p.tax && p.tax.assessmentMethod) || "UAV",
      principal_amount: (p.tax && p.tax.netBaseTax) || 0,
      rebate_amount: ((p.tax && p.tax.rebate) || 0) + ((p.tax && p.tax.earlyRebate) || 0) + ((p.tax && p.tax.exemptionDiscount) || 0),
      penalty_amount: (p.tax && p.tax.penalty) || 0,
      net_demand_amount: (p.tax && p.tax.totalTax) || 0,
      paid_amount: p.status === "Paid" ? ((p.tax && p.tax.totalTax) || 0) : 0,
      due_date: p.dueDate,
      status: p.status === "Paid" ? "Paid" : p.status === "Overdue" ? "Overdue" : "Unpaid",
    }));
    const allMut = loadJsonStorage(STORAGE_KEYS.MUTATIONS, () => []);
    mutations = currentUser.role === "citizen"
      ? allMut.filter((m) => m.requested_by_username === currentUser.username || properties.some((p) => p.id === m.property_code))
      : allMut;
    const allMn = loadJsonStorage(STORAGE_KEYS.M_NOTICES, getDefaultMunicipalNotices);
    municipalNotices = currentUser.role === "citizen"
      ? allMn.filter((mn) => properties.some((p) => p.id === mn.property_code))
      : allMn;
    const allNotifs = loadJsonStorage(STORAGE_KEYS.NOTIFS, () => []);
    dbNotifications = allNotifs.filter((n) => n.user_id === currentUser.id || n.role_target === currentUser.role);
    auditLogs = loadJsonStorage(STORAGE_KEYS.AUDIT, () => []);
    paymentAttempts = loadJsonStorage(STORAGE_KEYS.PAY_ATTEMPTS, () => []);
    defaultersList = hasRole(["super_admin", "municipal_officer", "tax_inspector", "cashier"])
      ? properties.filter((p) => p.status !== "Paid").map((p) => {
          const dDue = p.dueDate ? new Date(p.dueDate + "T00:00:00") : new Date();
          const daysOver = Math.floor((Date.now() - dDue.getTime()) / (1000 * 60 * 60 * 24));
          return {
            property_code: p.id, owner_name: p.ownerName, phone: p.phone, ward: p.ward, zone: p.zone,
            property_type: p.propertyType, assessment_year: p.assessmentYear, total_tax: p.tax.totalTax,
            penalty_amount: p.tax.penalty || 0, due_date: p.dueDate, status: p.status,
            days_overdue: daysOver, ulb_name: p.jurisdictionName || taxRules.municipalityName,
          };
        })
      : [];
    const todayIso = new Date().toISOString().slice(0, 10);
    const paidToday = properties.filter((p) => p.status === "Paid" && p.paymentDateIso === todayIso);
    cashierSummary = hasRole(["super_admin", "municipal_officer", "cashier"]) ? {
      todayCount: paidToday.length,
      todayTotal: paidToday.reduce((s, p) => s + Number(p.tax.totalTax || 0), 0),
      pendingReconciliations: properties.filter((p) => p.status === "Paid" && p.reconciliationStatus !== "Reconciled").length,
      failedOrBlockedAttempts: paymentAttempts.filter((a) => ["Failed", "Duplicate Blocked", "Cancelled"].includes(a.status)).length,
    } : null;
    helpdeskTickets = hasRole(["super_admin", "municipal_officer", "cashier"])
      ? loadJsonStorage(STORAGE_KEYS.HELPDESK, getDefaultHelpdeskTickets) : [];
    systemMasters = loadJsonStorage(STORAGE_KEYS.MASTERS, getDefaultSystemMasters);
    if (hasRole(["super_admin", "municipal_officer"])) {
      await renderAdminUsersTable();
      renderAdminWardsTable();
    }
  }

  document.getElementById("headerMunicipalityTitle").textContent = t("appTitle");
  populateJurisdictionSelectors();
  populateTaxEngineForm();
  updateLiveTaxPreview();
  refreshAllViews();
}

function switchTab(tabName) {
  document.querySelectorAll("#appScreen .nav-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll("#appScreen .tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
  if (tabName === "reports") renderSelectedReport();
}

function refreshAllViews() {
  renderNotifications();
  renderCitizenProfileCard();
  renderDashboard();
  renderRecordsTable();
  renderPaymentsSection();
  renderTaxDemandsTable();
  renderCashierSection();
  renderDefaultersSection();
  renderGrievancesTable();
  renderMutationsTable();
  renderMunicipalNoticesTable();
  renderAdminGovernancePanels();
  renderAuditLogsTable();
  renderSelectedReport();
}

// ==========================================================================
// 6. NOTIFICATIONS, DASHBOARD & CHARTS
// ==========================================================================
function renderNotifications() {
  const alerts = [];
  dbNotifications.forEach((n) => {
    const unreadDot = Number(n.is_read) === 0 ? "🔵 " : "";
    alerts.push(`${unreadDot}<strong>${escapeHtml(n.category)}:</strong> ${escapeHtml(n.message)} <span class="sub-cell">${escapeHtml(n.created_at || "")}</span>`);
  });
  properties.forEach((p) => {
    if (p.status === "Overdue") {
      alerts.push(`<strong>Overdue Tax:</strong> ${escapeHtml(p.id)} (${escapeHtml(p.ownerName)}) — ${formatINR(p.tax.totalTax)}`);
    } else if (p.status === "Pending") {
      alerts.push(`<strong>Tax Due:</strong> ${escapeHtml(p.id)} due by ${escapeHtml(p.dueDate || taxRules.assessmentDueDate)}`);
    }
  });
  grievances.forEach((g) => {
    if (g.status === "Submitted" || g.status === "Under Review") {
      alerts.push(`<strong>Application ${escapeHtml(g.application_no)}:</strong> ${escapeHtml(g.request_type)} (${escapeHtml(g.status)})`);
    }
  });

  const unreadCount = dbNotifications.filter((n) => Number(n.is_read) === 0).length + alerts.length - dbNotifications.length;
  document.getElementById("notifCountBadge").textContent = Math.max(0, unreadCount);
  const markReadBtn = dbNotifications.some((n) => Number(n.is_read) === 0)
    ? `<div class="notif-item" style="text-align:right;"><button type="button" class="btn-link" id="markAllNotifsReadBtn">Mark notifications read</button></div>`
    : "";
  document.getElementById("notifDropdown").innerHTML = (markReadBtn + (alerts.length
    ? alerts.map((a) => `<div class="notif-item">${a}</div>`).join("")
    : `<div class="notif-item">No pending tax dues or alerts.</div>`));
}

async function markAllNotificationsRead() {
  if (useMysqlBackend) {
    try {
      await callApi("mark_notification_read", { all: true });
      await loadPortalData();
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }
  const all = loadJsonStorage(STORAGE_KEYS.NOTIFS, () => []);
  all.forEach((n) => {
    if (n.user_id === currentUser.id || n.role_target === currentUser.role) n.is_read = 1;
  });
  saveJsonStorage(STORAGE_KEYS.NOTIFS, all);
  await loadPortalData();
}

function renderDashboard() {
  let totalAssessed = 0;
  let totalCollected = 0;
  let totalPending = 0;
  let overdueCount = 0;
  let overdueAmount = 0;
  let paidCount = 0;
  let pendingCount = 0;
  let todayCollected = 0;
  let todayCount = 0;
  let activeCount = 0;

  const todayIso = new Date().toISOString().slice(0, 10);
  const wardMap = {};
  const typeMap = {
    Residential: { count: 0, amount: 0 },
    Commercial: { count: 0, amount: 0 },
    "Mixed Use": { count: 0, amount: 0 },
    Industrial: { count: 0, amount: 0 },
  };
  const monthlyMap = { Apr: 0, May: 0, Jun: 0, Jul: 0, Aug: 0, Sep: 0, Oct: 0, Nov: 0, Dec: 0 };
  const allTxns = [];

  properties.forEach((p) => {
    const amt = Number(p.tax ? p.tax.totalTax : 0);
    totalAssessed += amt;
    if ((p.propertyStatus || "Active") === "Active") activeCount++;

    if (!wardMap[p.ward]) wardMap[p.ward] = { total: 0, collected: 0 };
    wardMap[p.ward].total += amt;

    if (typeMap[p.propertyType]) {
      typeMap[p.propertyType].count++;
      typeMap[p.propertyType].amount += amt;
    }

    if (p.status === "Paid") {
      totalCollected += amt;
      paidCount++;
      wardMap[p.ward].collected += amt;

      if (p.paymentDateIso === todayIso) {
        todayCollected += amt;
        todayCount++;
      }
      const paidDate = p.paymentDateIso ? new Date(p.paymentDateIso) : new Date();
      const mName = paidDate.toLocaleString("en-US", { month: "short" });
      if (monthlyMap[mName] !== undefined) monthlyMap[mName] += amt;

      allTxns.push({
        receiptNo: p.receiptNo || "RCPT",
        txnId: p.transactionId || "TXN",
        propId: p.id,
        amount: amt,
        method: p.paymentMethod || "Sandbox",
        date: p.paymentDate || "-",
      });
    } else if (p.status === "Overdue") {
      totalPending += amt;
      overdueAmount += amt;
      overdueCount++;
      pendingCount++;
    } else {
      totalPending += amt;
      pendingCount++;
    }
  });

  document.getElementById("kpiTotalProperties").textContent = properties.length;
  document.getElementById("kpiActiveNote").textContent = `${activeCount} active records`;
  document.getElementById("kpiTotalAssessed").textContent = formatINR(totalAssessed);
  document.getElementById("kpiCollected").textContent = formatINR(totalCollected);
  document.getElementById("kpiPaidCount").textContent = `${paidCount} properties paid`;
  document.getElementById("kpiPending").textContent = formatINR(totalPending);
  document.getElementById("kpiPendingCount").textContent = `${pendingCount} unpaid properties`;
  document.getElementById("kpiOverdue").textContent = overdueCount;
  document.getElementById("kpiOverdueAmount").textContent = `${formatINR(overdueAmount)} overdue`;
  document.getElementById("kpiTodayCollected").textContent = formatINR(todayCollected);
  document.getElementById("kpiTodayCount").textContent = `${todayCount} payments today`;

  // Monthly Bar Chart
  const maxMonthVal = Math.max(1, ...Object.values(monthlyMap));
  document.getElementById("monthlyChart").innerHTML = Object.entries(monthlyMap)
    .map(([m, val]) => {
      const hPct = Math.round((val / maxMonthVal) * 115);
      return `
        <div class="bar-col">
          <span class="bar-val">${val > 0 ? "₹" + Math.round(val / 1000) + "k" : "0"}</span>
          <div class="bar-rect" style="height: ${Math.max(4, hPct)}px" title="${m}: ${formatINR(val)}"></div>
          <span class="bar-label">${m}</span>
        </div>
      `;
    })
    .join("");

  // Ward-wise Chart
  document.getElementById("wardChart").innerHTML = Object.entries(wardMap)
    .map(([ward, info]) => {
      const pct = info.total > 0 ? Math.round((info.collected / info.total) * 100) : 0;
      return `
        <div class="breakdown-item">
          <div class="breakdown-top"><span>${escapeHtml(ward)}</span><span>${formatINR(info.collected)} / ${formatINR(info.total)}</span></div>
          <div class="progress-track"><div class="progress-fill" style="width: ${pct}%"></div></div>
          <div class="breakdown-sub">${pct}% collected</div>
        </div>
      `;
    })
    .join("") || `<p class="empty-state">No ward data.</p>`;

  // Residential vs Commercial Breakdown
  document.getElementById("typeBreakdown").innerHTML = Object.entries(typeMap)
    .map(([type, info]) => {
      const pct = totalAssessed > 0 ? Math.round((info.amount / totalAssessed) * 100) : 0;
      return `
        <div class="breakdown-item">
          <div class="breakdown-top"><span>${escapeHtml(type)} (${info.count})</span><span>${formatINR(info.amount)}</span></div>
          <div class="progress-track"><div class="progress-fill" style="width: ${pct}%"></div></div>
          <div class="breakdown-sub">${pct}% of assessed demand</div>
        </div>
      `;
    })
    .join("");

  // Recent Transactions
  document.getElementById("recentTransactionsBody").innerHTML = allTxns.length
    ? allTxns.slice(0, 5).map((tx) => `
        <tr>
          <td><strong>${escapeHtml(tx.receiptNo)}</strong><span class="sub-cell">${escapeHtml(tx.txnId)}</span></td>
          <td>${escapeHtml(tx.propId)}</td>
          <td><strong>${formatINR(tx.amount)}</strong></td>
          <td>${escapeHtml(tx.method)}</td>
          <td>${escapeHtml(tx.date)}</td>
        </tr>
      `).join("")
    : `<tr><td colspan="5" class="empty-state">No verified transactions yet.</td></tr>`;

  // Recent Registrations
  document.getElementById("recentTableBody").innerHTML = properties.length
    ? [...properties].slice(-5).reverse().map((p) => {
        const bCls = p.status === "Paid" ? "badge-paid" : p.status === "Overdue" ? "badge-overdue" : "badge-pending";
        return `
          <tr>
            <td><strong>${escapeHtml(p.id)}</strong></td>
            <td>${escapeHtml(p.ownerName)}</td>
            <td>${escapeHtml(p.ward)}</td>
            <td><strong>${formatINR(p.tax.totalTax)}</strong></td>
            <td><span class="badge ${bCls}">${escapeHtml(p.status)}</span></td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="5" class="empty-state">No properties registered.</td></tr>`;
}

// ==========================================================================
// 7. PROPERTY MANAGEMENT (CRUD, SEARCH, DOSSIER, DOCUMENTS)
// ==========================================================================
function renderRecordsTable() {
  const q = document.getElementById("searchInput").value.trim().toLowerCase();
  const wardF = document.getElementById("filterWard").value;
  const typeF = document.getElementById("filterType").value;
  const statusF = document.getElementById("filterStatus").value;

  const filtered = properties.filter((p) => {
    const mSearch = !q || p.id.toLowerCase().includes(q) || p.ownerName.toLowerCase().includes(q) || p.address.toLowerCase().includes(q) || p.phone.includes(q);
    const mWard = wardF === "ALL" || p.ward === wardF;
    const mType = typeF === "ALL" || p.propertyType === typeF;
    const mStatus = statusF === "ALL" || p.status === statusF;
    return mSearch && mWard && mType && mStatus;
  });

  const tbody = document.getElementById("recordsTableBody");
  const emptyMsg = document.getElementById("emptyRecordsMsg");
  const st = TABLE_STATE.properties;
  const sorted = sortByKey(filtered, st.sortKey, st.sortDir, (p, key) => (key === "totalTax" ? Number(p.tax ? p.tax.totalTax : 0) : p[key]));
  updateSortIndicators("properties");
  const pg = paginateRows(sorted, st);
  renderPaginationBar("propertiesPaginationBar", "properties", pg, renderRecordsTable);

  if (!pg.slice.length) {
    tbody.innerHTML = "";
    emptyMsg.classList.remove("hidden");
    return;
  }
  emptyMsg.classList.add("hidden");

  const canEdit = hasRole(["super_admin", "municipal_officer", "tax_inspector", "citizen"]);
  const canApprove = hasRole(["super_admin", "municipal_officer"]);
  const canInspect = hasRole(["super_admin", "municipal_officer", "tax_inspector"]);
  const canDelete = hasRole(["super_admin", "municipal_officer"]);
  const canPay = hasRole(["super_admin", "municipal_officer", "cashier", "citizen"]);

  tbody.innerHTML = pg.slice.map((p) => {
    const bCls = p.status === "Paid" ? "badge-paid" : p.status === "Overdue" ? "badge-overdue" : "badge-pending";
    const payOrRcpt = p.status === "Paid"
      ? `<button class="btn btn-sm btn-outline" data-action="receipt" data-id="${escapeHtml(p.id)}">${escapeHtml(t("receiptShortBtn"))}</button>`
      : (canPay ? `<button class="btn btn-sm btn-success" data-action="pay" data-id="${escapeHtml(p.id)}">${escapeHtml(t("payTaxBtn"))}</button>` : "");
    const verifyBtn = canApprove
      ? `<button class="btn btn-sm btn-primary" data-action="review" data-id="${escapeHtml(p.id)}">${escapeHtml(t("verifyBtn"))}</button>`
      : "";
    const inspectBtn = canInspect
      ? `<button class="btn btn-sm btn-outline" data-action="inspect" data-id="${escapeHtml(p.id)}">${escapeHtml(t("inspectBtn"))}</button>`
      : "";

    return `
      <tr>
        <td>
          <strong>${escapeHtml(p.id)}</strong>
          <span class="sub-cell">${escapeHtml(translateStatusLabel(p.propertyStatus || "Active"))} &bull; Reg ${escapeHtml(p.registeredAt || "-")}</span>
        </td>
        <td>
          <strong>${escapeHtml(p.ownerName)}</strong>
          <span class="sub-cell">${escapeHtml(p.phone)}</span>
        </td>
        <td>
          ${escapeHtml(p.ward)} (${escapeHtml(p.zone || "Central Zone")})
          <span class="sub-cell">${escapeHtml(p.address)}</span>
        </td>
        <td>
          ${escapeHtml(p.propertyType)} &bull; ${escapeHtml(p.propertyUsage || "Self-Occupied")}
          <span class="sub-cell">${Number(p.areaSqFt)} sq.ft &bull; ${Number(p.floors)} fl &bull; ${escapeHtml(p.constructionType)}</span>
        </td>
        <td>
          <strong>${formatINR(p.tax.totalTax)}</strong>
          <span class="sub-cell">AY ${escapeHtml(p.assessmentYear)}</span>
        </td>
        <td><span class="badge ${bCls}">${escapeHtml(translateStatusLabel(p.status))}</span></td>
        <td>
          <div class="action-group">
            ${payOrRcpt}
            ${verifyBtn}
            ${inspectBtn}
            <button class="btn btn-sm btn-outline" data-action="dossier" data-id="${escapeHtml(p.id)}">${escapeHtml(t("dossierDocsBtn"))}</button>
            ${canEdit ? `<button class="btn btn-sm btn-outline" data-action="edit" data-id="${escapeHtml(p.id)}">${escapeHtml(t("editBtn"))}</button>` : ""}
            ${canDelete ? `<button class="btn btn-sm btn-outline-danger" data-action="delete" data-id="${escapeHtml(p.id)}">${escapeHtml(t("deleteBtn"))}</button>` : ""}
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

function getRuleSourceBadgeHtml(ruleSourceType) {
  if (ruleSourceType === "OFFICIAL_VERIFIED_REF") {
    return `<span class="badge badge-official">${escapeHtml(t("officialRefBadge"))}</span>`;
  }
  return `<span class="badge badge-demo">${escapeHtml(t("demoPresetBadge"))}</span>`;
}

function populateJurisdictionSelectors() {
  const list = (jurisdictions && jurisdictions.length) ? jurisdictions : getDefaultJurisdictions();
  const propSel = document.getElementById("jurisdictionId");
  if (propSel) {
    const prev = propSel.value;
    propSel.innerHTML = list.map((j) =>
      `<option value="${j.id}">${escapeHtml(j.ulb_name)} (${escapeHtml(j.state_name)})</option>`
    ).join("");
    if (prev && list.some((j) => String(j.id) === String(prev))) {
      propSel.value = prev;
    } else if (list[0]) {
      propSel.value = String(list[0].id);
    }
    syncPropertyWardZoneOptions();
  }

  const engSel = document.getElementById("engineJurisdictionSelect");
  if (engSel) {
    engSel.innerHTML = list.map((j) =>
      `<option value="${j.id}">${escapeHtml(j.jurisdiction_code)} &mdash; ${escapeHtml(j.ulb_name)} (${escapeHtml(j.state_name)})</option>`
    ).join("");
    if (!list.some((j) => Number(j.id) === Number(selectedEngineJurisdictionId))) {
      selectedEngineJurisdictionId = list[0] ? list[0].id : 1;
    }
    engSel.value = String(selectedEngineJurisdictionId);
  }

  const repJurSel = document.getElementById("reportJurisdictionFilter");
  if (repJurSel) {
    const prevRep = repJurSel.value;
    repJurSel.innerHTML = `<option value="">${escapeHtml(t("allMunicipalitiesOpt"))}</option>` +
      list.map((j) => `<option value="${j.id}">${escapeHtml(j.ulb_name)} (${escapeHtml(j.state_name)})</option>`).join("");
    if (prevRep && list.some((j) => String(j.id) === String(prevRep))) {
      repJurSel.value = prevRep;
    }
  }
}

function syncPropertyWardZoneOptions() {
  const jurIdEl = document.getElementById("jurisdictionId");
  const wardEl = document.getElementById("ward");
  const zoneEl = document.getElementById("zone");
  if (!jurIdEl || !wardEl || !zoneEl) return;

  const jurId = Number(jurIdEl.value || 1);
  const { jur, ver } = resolveJurisdictionRule(jurId);

  const jurWards = (wards || []).filter((w) => !w.jurisdiction_id || Number(w.jurisdiction_id) === jurId);
  const wardOptions = jurWards.length ? jurWards : getDefaultWards().filter((w) => Number(w.jurisdiction_id) === jurId || jurId === 1);
  const prevWard = wardEl.value;
  wardEl.innerHTML = wardOptions.map((w) => `<option value="${escapeHtml(w.ward_name)}">${escapeHtml(w.ward_name)}</option>`).join("");
  if (prevWard && wardOptions.some((w) => w.ward_name === prevWard)) {
    wardEl.value = prevWard;
  }

  const jurZones = (jur.zones && jur.zones.length)
    ? jur.zones
    : [{ zone_name: "Central Zone" }, { zone_name: "North Zone" }, { zone_name: "South Zone" }, { zone_name: "East Zone" }, { zone_name: "West Zone" }];
  const prevZone = zoneEl.value;
  zoneEl.innerHTML = jurZones.map((z) => `<option value="${escapeHtml(z.zone_name)}">${escapeHtml(z.zone_name)}</option>`).join("");
  if (prevZone && jurZones.some((z) => z.zone_name === prevZone)) {
    zoneEl.value = prevZone;
  } else {
    const matchedWard = wardOptions.find((w) => w.ward_name === wardEl.value);
    if (matchedWard && matchedWard.zone && jurZones.some((z) => z.zone_name === matchedWard.zone)) {
      zoneEl.value = matchedWard.zone;
    }
  }

  const method = String(ver.assessment_method || "UAV").toUpperCase();
  const gvGroup = document.getElementById("guidanceValueGroup");
  const arvGroup = document.getElementById("annualRentGroup");
  if (gvGroup) gvGroup.classList.toggle("method-highlight", method === "CV");
  if (arvGroup) arvGroup.classList.toggle("method-highlight", method === "ARV");

  const banner = document.getElementById("propRuleBanner");
  if (banner) {
    banner.innerHTML = `<span class="badge">${escapeHtml(method)}</span> <code>${escapeHtml(ver.version_code)}</code> ${getRuleSourceBadgeHtml(ver.rule_source_type)}`;
  }
}

function updateLiveTaxPreview() {
  const jurId = Number((document.getElementById("jurisdictionId") && document.getElementById("jurisdictionId").value) || 1);
  const input = {
    jurisdictionId: jurId,
    areaSqFt: document.getElementById("areaSqFt").value,
    parkingSqFt: (document.getElementById("parkingSqFt") && document.getElementById("parkingSqFt").value) || 0,
    propertyType: document.getElementById("propertyType").value,
    constructionType: document.getElementById("constructionType").value,
    floors: document.getElementById("floors").value,
    constructionYear: (document.getElementById("constructionYear") && document.getElementById("constructionYear").value) || null,
    guidanceValuePerSqFt: (document.getElementById("guidanceValueSqFt") && document.getElementById("guidanceValueSqFt").value) || null,
    annualRentValue: (document.getElementById("annualRentValue") && document.getElementById("annualRentValue").value) || null,
    ward: document.getElementById("ward").value,
    zone: document.getElementById("zone").value,
    selfOccupied: document.getElementById("selfOccupied").checked,
    exemptionCategory: document.getElementById("exemptionCategory").value,
    dueDate: document.getElementById("dueDate").value,
    status: "Pending",
  };
  const tax = calculateTaxBreakdown(input);
  const cessRowsHtml = (tax.cessBreakdown || []).map((c) =>
    `<div class="preview-row"><span>${escapeHtml(c.name)} (${c.pct}%)</span><span>+ ${formatINR(c.amount)}</span></div>`
  ).join("");
  const unitLabel = tax.assessmentMethod === "CV" ? "% of CV" : tax.assessmentMethod === "ARV" ? "% of ARV" : "/ sq.ft";

  document.getElementById("liveTaxPreview").innerHTML = `
    <div class="preview-row"><span>Jurisdiction / Basis</span><span><strong>${escapeHtml(tax.jurisdictionCode)}</strong> &bull; ${escapeHtml(tax.assessmentMethod)}</span></div>
    <div class="preview-row"><span>Rule Version</span><span><code>${escapeHtml(tax.versionCode)}</code> ${getRuleSourceBadgeHtml(tax.ruleSourceType)}</span></div>
    <div class="preview-row"><span>Assessed Value (${escapeHtml(tax.assessmentMethod)})</span><span>${formatINR(tax.assessedAnnualValue)}</span></div>
    <div class="preview-row"><span>Depreciation / Repair Allowance</span><span>- ${formatINR(tax.depreciationAmount || 0)}</span></div>
    <div class="preview-row"><span>Category Rate (${escapeHtml(input.propertyType)})</span><span>${tax.assessmentMethod === "UAV" ? "₹" : ""}${tax.usageRate.toFixed(2)} ${unitLabel}</span></div>
    <div class="preview-row"><span>Construction (${escapeHtml(input.constructionType)}) &bull; Ward</span><span>${tax.constructionMultiplier}x &bull; ${tax.wardMultiplier}x</span></div>
    <div class="preview-row"><span>Gross Base Tax</span><span>${formatINR(tax.grossBaseTax)}</span></div>
    <div class="preview-row"><span>Self-Occupied Rebate</span><span>- ${formatINR(tax.rebate)}</span></div>
    ${tax.earlyRebate ? `<div class="preview-row"><span>Early Lump-Sum Rebate</span><span>- ${formatINR(tax.earlyRebate)}</span></div>` : ""}
    <div class="preview-row"><span>Category Exemption</span><span>- ${formatINR(tax.exemptionDiscount)}</span></div>
    ${cessRowsHtml}
    <div class="preview-row"><span>Late Fee / Interest</span><span>+ ${formatINR(tax.penalty)}</span></div>
    <div class="preview-total"><span>Total Annual Tax Payable</span><span>${formatINR(tax.totalTax)}</span></div>
  `;
}

function resetPropertyForm() {
  document.getElementById("propertyForm").reset();
  document.getElementById("editingId").value = "";
  const jurSel = document.getElementById("jurisdictionId");
  if (jurSel && jurSel.options.length > 0) {
    jurSel.value = jurSel.options[0].value;
    syncPropertyWardZoneOptions();
  }
  if (document.getElementById("assessmentNumber")) document.getElementById("assessmentNumber").value = "";
  if (document.getElementById("district")) document.getElementById("district").value = "";
  if (document.getElementById("landAreaSqFt")) document.getElementById("landAreaSqFt").value = "";
  document.getElementById("areaSqFt").value = 1000;
  if (document.getElementById("parkingSqFt")) document.getElementById("parkingSqFt").value = 0;
  if (document.getElementById("constructionYear")) document.getElementById("constructionYear").value = "";
  if (document.getElementById("guidanceValueSqFt")) document.getElementById("guidanceValueSqFt").value = "";
  if (document.getElementById("annualRentValue")) document.getElementById("annualRentValue").value = "";
  document.getElementById("floors").value = 1;
  document.getElementById("dueDate").value = taxRules.assessmentDueDate || "2026-06-30";
  document.getElementById("selfOccupied").checked = true;
  const transferGroup = document.getElementById("transferReasonGroup");
  if (transferGroup) transferGroup.classList.add("hidden");
  const isCitizen = hasRole(["citizen"]);
  const propStatusEl = document.getElementById("propertyStatus");
  if (propStatusEl) {
    propStatusEl.value = isCitizen ? "Pending Verification" : "Active";
    propStatusEl.disabled = isCitizen;
  }
  if (isCitizen && currentUser) {
    document.getElementById("ownerName").value = currentUser.fullName || "";
    document.getElementById("phone").value = currentUser.phone || "";
    document.getElementById("ownerEmail").value = currentUser.email || "";
  }
  document.getElementById("formHeading").textContent = t("registerHeading");
  updateLiveTaxPreview();
}

async function handlePropertySubmit(event) {
  event.preventDefault();
  const editingId = document.getElementById("editingId").value;
  const jurId = Number((document.getElementById("jurisdictionId") && document.getElementById("jurisdictionId").value) || 1);
  const payload = {
    id: editingId || undefined,
    jurisdictionId: jurId,
    assessmentNumber: (document.getElementById("assessmentNumber") && document.getElementById("assessmentNumber").value.trim()) || "",
    district: (document.getElementById("district") && document.getElementById("district").value.trim()) || "",
    landAreaSqFt: (document.getElementById("landAreaSqFt") && document.getElementById("landAreaSqFt").value) ? Number(document.getElementById("landAreaSqFt").value) : null,
    ownerName: document.getElementById("ownerName").value.trim(),
    phone: document.getElementById("phone").value.trim(),
    email: document.getElementById("ownerEmail").value.trim(),
    ward: document.getElementById("ward").value,
    zone: document.getElementById("zone").value,
    assessmentYear: document.getElementById("assessmentYear").value,
    address: document.getElementById("address").value.trim(),
    propertyType: document.getElementById("propertyType").value,
    propertyUsage: document.getElementById("propertyUsage").value,
    constructionType: document.getElementById("constructionType").value,
    exemptionCategory: document.getElementById("exemptionCategory").value,
    areaSqFt: Number(document.getElementById("areaSqFt").value),
    parkingSqFt: Number((document.getElementById("parkingSqFt") && document.getElementById("parkingSqFt").value) || 0),
    constructionYear: (document.getElementById("constructionYear") && document.getElementById("constructionYear").value) ? Number(document.getElementById("constructionYear").value) : null,
    guidanceValuePerSqFt: (document.getElementById("guidanceValueSqFt") && document.getElementById("guidanceValueSqFt").value) ? Number(document.getElementById("guidanceValueSqFt").value) : null,
    annualRentValue: (document.getElementById("annualRentValue") && document.getElementById("annualRentValue").value) ? Number(document.getElementById("annualRentValue").value) : null,
    floors: Number(document.getElementById("floors").value),
    dueDate: document.getElementById("dueDate").value,
    propertyStatus: document.getElementById("propertyStatus").value,
    transferReason: document.getElementById("transferReason").value.trim(),
    selfOccupied: document.getElementById("selfOccupied").checked,
  };

  const existing = editingId ? properties.find((p) => p.id === editingId) : null;
  payload.tax = calculateTaxBreakdown({ ...payload, status: existing ? existing.status : "Pending" });

  if (useMysqlBackend) {
    try {
      const res = await callApi("save_property", payload);
      await loadPortalData();
      document.getElementById("propertyFormDrawer").classList.add("hidden");
      resetPropertyForm();
      showToast(`Property ${res.id} saved in MySQL.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const allProps = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
  const todayIso = new Date().toISOString().slice(0, 10);

  if (editingId) {
    const idx = allProps.findIndex((p) => p.id === editingId);
    if (idx !== -1) {
      const old = allProps[idx];
      const ownHist = [...(old.ownershipHistory || [])];
      if (old.ownerName.toLowerCase() !== payload.ownerName.toLowerCase()) {
        ownHist.unshift({
          previous_owner: old.ownerName,
          new_owner: payload.ownerName,
          transfer_reason: payload.transferReason || "Owner record update",
          changed_by: currentUser.username,
          changed_at: todayIso,
        });
      }
      const assHist = [...(old.assessmentHistory || [])];
      assHist.unshift({
        assessment_year: payload.assessmentYear,
        version_code: payload.tax.versionCode,
        assessment_method: payload.tax.assessmentMethod,
        rule_source_type: payload.tax.ruleSourceType,
        assessed_amount: payload.tax.totalTax,
        rebate_amount: payload.tax.rebate + (payload.tax.earlyRebate || 0) + payload.tax.exemptionDiscount,
        penalty_amount: payload.tax.penalty,
        assessed_by: currentUser.username,
        assessed_at: todayIso,
      });
      allProps[idx] = {
        ...old,
        ...payload,
        jurisdictionCode: payload.tax.jurisdictionCode,
        jurisdictionName: payload.tax.jurisdictionName,
        ruleVersionId: payload.tax.ruleVersionId,
        versionCode: payload.tax.versionCode,
        assessmentMethod: payload.tax.assessmentMethod,
        ruleSourceType: payload.tax.ruleSourceType,
        propertyStatus: currentUser.role === "citizen" ? "Pending Verification" : payload.propertyStatus,
        ownershipHistory: ownHist,
        assessmentHistory: assHist,
      };
      appendLocalAudit("UPDATE_PROPERTY", "property", editingId, `Updated property ${editingId}`);
    }
    showToast(`Property ${editingId} updated.`, "success");
  } else {
    const dupProp = allProps.find((p) =>
      (p.ward === payload.ward && p.address.trim().toLowerCase() === payload.address.toLowerCase()) ||
      (payload.assessmentNumber && p.assessmentNumber && p.assessmentNumber.toUpperCase() === payload.assessmentNumber.toUpperCase())
    );
    if (dupProp) {
      showToast(`Duplicate property detected (${dupProp.id} matches ward + address or assessment number).`, "error");
      return;
    }
    const maxNum = allProps.reduce((m, p) => {
      const match = String(p.id).match(/(\d+)$/);
      return Math.max(m, match ? parseInt(match[1], 10) : 100);
    }, 100);
    const newId = `HTX-2026-${maxNum + 1}`;
    const newRec = {
      ...payload,
      id: newId,
      jurisdictionCode: payload.tax.jurisdictionCode,
      jurisdictionName: payload.tax.jurisdictionName,
      ruleVersionId: payload.tax.ruleVersionId,
      versionCode: payload.tax.versionCode,
      assessmentMethod: payload.tax.assessmentMethod,
      ruleSourceType: payload.tax.ruleSourceType,
      ownerUserId: currentUser.role === "citizen" ? currentUser.id : null,
      email: payload.email || (currentUser.role === "citizen" ? currentUser.email : ""),
      propertyStatus: currentUser.role === "citizen" ? "Pending Verification" : payload.propertyStatus,
      status: payload.tax.penalty > 0 ? "Overdue" : "Pending",
      registeredAt: todayIso,
      ownershipHistory: [],
      documents: [],
      assessmentHistory: [{
        assessment_year: payload.assessmentYear,
        version_code: payload.tax.versionCode,
        assessment_method: payload.tax.assessmentMethod,
        rule_source_type: payload.tax.ruleSourceType,
        assessed_amount: payload.tax.totalTax,
        rebate_amount: payload.tax.rebate + (payload.tax.earlyRebate || 0) + payload.tax.exemptionDiscount,
        penalty_amount: payload.tax.penalty,
        assessed_by: currentUser.username,
        assessed_at: todayIso,
      }],
      payments: [],
    };
    allProps.push(newRec);
    appendLocalAudit("REGISTER_PROPERTY", "property", newId, `Registered property ${newId}`);
    showToast(`Property registered with ID ${newId}.`, "success");
  }

  saveJsonStorage(STORAGE_KEYS.PROPS, allProps);
  document.getElementById("propertyFormDrawer").classList.add("hidden");
  resetPropertyForm();
  await loadPortalData();
}

function startEditProperty(propertyId) {
  const prop = properties.find((p) => p.id === propertyId);
  if (!prop) return;
  document.getElementById("propertyFormDrawer").classList.remove("hidden");
  document.getElementById("editingId").value = prop.id;
  const jurSel = document.getElementById("jurisdictionId");
  if (jurSel) {
    jurSel.value = String(prop.jurisdictionId || 1);
    syncPropertyWardZoneOptions();
  }
  document.getElementById("ownerName").value = prop.ownerName;
  document.getElementById("phone").value = prop.phone;
  document.getElementById("ownerEmail").value = prop.email || "";
  document.getElementById("ward").value = prop.ward;
  document.getElementById("zone").value = prop.zone || "Central Zone";
  if (document.getElementById("assessmentNumber")) document.getElementById("assessmentNumber").value = prop.assessmentNumber || "";
  if (document.getElementById("district")) document.getElementById("district").value = prop.district || "";
  if (document.getElementById("landAreaSqFt")) document.getElementById("landAreaSqFt").value = prop.landAreaSqFt || "";
  document.getElementById("assessmentYear").value = prop.assessmentYear;
  document.getElementById("address").value = prop.address;
  document.getElementById("propertyType").value = prop.propertyType;
  document.getElementById("propertyUsage").value = prop.propertyUsage || "Self-Occupied";
  document.getElementById("constructionType").value = prop.constructionType;
  document.getElementById("exemptionCategory").value = prop.exemptionCategory || "None";
  document.getElementById("areaSqFt").value = prop.areaSqFt;
  if (document.getElementById("parkingSqFt")) document.getElementById("parkingSqFt").value = prop.parkingSqFt || 0;
  if (document.getElementById("constructionYear")) document.getElementById("constructionYear").value = prop.constructionYear || "";
  if (document.getElementById("guidanceValueSqFt")) document.getElementById("guidanceValueSqFt").value = prop.guidanceValuePerSqFt || "";
  if (document.getElementById("annualRentValue")) document.getElementById("annualRentValue").value = prop.annualRentValue || "";
  document.getElementById("floors").value = prop.floors;
  document.getElementById("dueDate").value = prop.dueDate || "2026-06-30";
  const propStatusEl = document.getElementById("propertyStatus");
  propStatusEl.value = prop.propertyStatus || "Active";
  propStatusEl.disabled = hasRole(["citizen"]);
  const transferGroup = document.getElementById("transferReasonGroup");
  if (transferGroup) transferGroup.classList.remove("hidden");
  document.getElementById("selfOccupied").checked = Boolean(prop.selfOccupied);
  document.getElementById("formHeading").textContent = `Edit Property (${prop.id})`;
  updateLiveTaxPreview();
  switchTab("properties");
}

function openPropertyDossier(propertyId) {
  const prop = properties.find((p) => p.id === propertyId);
  if (!prop) return;
  activeDossierPropertyId = propertyId;

  const apiUrl = (window.APP_CONFIG && window.APP_CONFIG.API_URL) || "../backend/api.php";
  const canVerifyDoc = hasRole(["super_admin", "municipal_officer", "tax_inspector"]);
  const docsHtml = (prop.documents && prop.documents.length)
    ? prop.documents.map((d) => {
        const dlLink = (useMysqlBackend && d.id)
          ? ` &mdash; <a href="${escapeHtml(apiUrl)}?action=download_document&id=${encodeURIComponent(d.id)}" target="_blank" rel="noopener">Download</a>`
          : "";
        const vStatus = d.verification_status || "Pending";
        const vCls = vStatus === "Verified" ? "badge-paid" : vStatus === "Rejected" ? "badge-overdue" : "badge-pending";
        const verifyBtns = (canVerifyDoc && d.id && vStatus === "Pending")
          ? ` <button type="button" class="btn btn-sm btn-success" data-verify-doc="${d.id}" data-verify-status="Verified">Verify</button> <button type="button" class="btn btn-sm btn-outline-danger" data-verify-doc="${d.id}" data-verify-status="Rejected">Reject</button>`
          : "";
        return `<li><strong>${escapeHtml(d.doc_type)}:</strong> ${escapeHtml(d.file_name)} <span class="badge ${vCls}">${escapeHtml(vStatus)}</span> <span class="muted-tag">(${escapeHtml(d.uploaded_by)} &bull; ${escapeHtml(d.uploaded_at || "")})</span>${dlLink}${verifyBtns}</li>`;
      }).join("")
    : `<li class="muted">No documents uploaded yet.</li>`;

  const ownHtml = (prop.ownershipHistory && prop.ownershipHistory.length)
    ? prop.ownershipHistory.map((o) => `<li>${escapeHtml(o.previous_owner)} &rarr; <strong>${escapeHtml(o.new_owner)}</strong> (${escapeHtml(o.transfer_reason || "")})</li>`).join("")
    : `<li class="muted">Original owner on record (${escapeHtml(prop.ownerName)}).</li>`;

  const assHtml = (prop.assessmentHistory && prop.assessmentHistory.length)
    ? prop.assessmentHistory.map((a) => `<li>AY ${escapeHtml(a.assessment_year)} [${escapeHtml(a.version_code || "LEGACY")} &bull; ${escapeHtml(a.assessment_method || "UAV")}]: <strong>${formatINR(a.assessed_amount)}</strong> (Rebate ${formatINR(a.rebate_amount)}, Penalty ${formatINR(a.penalty_amount)}) — ${escapeHtml(a.assessed_by)}</li>`).join("")
    : `<li class="muted">Current assessment: ${formatINR(prop.tax.totalTax)}</li>`;

  const inspHtml = (prop.inspections && prop.inspections.length)
    ? prop.inspections.map((i) => `<li><strong>${escapeHtml(i.inspection_status)}</strong> by ${escapeHtml(i.inspector_username)} (${escapeHtml(i.inspected_at || "")}): ${escapeHtml(i.remarks)}${i.recommended_area_sqft ? ` [Rec Area: ${i.recommended_area_sqft} sq.ft]` : ""}${i.recommended_type ? ` [Rec Type: ${escapeHtml(i.recommended_type)}]` : ""}</li>`).join("")
    : `<li class="muted">No field inspections recorded yet.</li>`;

  document.getElementById("propDetailsBody").innerHTML = `
    <div class="payment-summary">
      <p><strong>Property ID:</strong> ${escapeHtml(prop.id)} &bull; <strong>Status:</strong> ${escapeHtml(prop.propertyStatus || "Active")}</p>
      <p><strong>Jurisdiction:</strong> ${escapeHtml(prop.jurisdictionName || taxRules.municipalityName)} &bull; <strong>Rule:</strong> <code>${escapeHtml(prop.versionCode || prop.tax.versionCode || "DEMO-UAV-v1")}</code> (${escapeHtml(prop.assessmentMethod || prop.tax.assessmentMethod || "UAV")}) ${getRuleSourceBadgeHtml(prop.ruleSourceType || prop.tax.ruleSourceType)}</p>
      <p><strong>Owner:</strong> ${escapeHtml(prop.ownerName)} (${escapeHtml(prop.phone)})</p>
      <p><strong>Location:</strong> ${escapeHtml(prop.address)}, ${escapeHtml(prop.ward)}, ${escapeHtml(prop.zone || "")}</p>
      <p><strong>Registration Date:</strong> ${escapeHtml(prop.registeredAt || "-")}</p>
    </div>
    <div class="dossier-section">
      <h4>Ownership History</h4>
      <ul class="rule-list">${ownHtml}</ul>
    </div>
    <div class="dossier-section">
      <h4>Assessment History</h4>
      <ul class="rule-list">${assHtml}</ul>
    </div>
    <div class="dossier-section">
      <h4>Tax Inspector Field Inspections</h4>
      <ul class="rule-list">${inspHtml}</ul>
    </div>
    <div class="dossier-section">
      <h4>Uploaded Documents</h4>
      <ul class="rule-list">${docsHtml}</ul>
    </div>
  `;
  document.getElementById("propertyDetailsModal").classList.remove("hidden");
}

async function handleDocumentUpload(event) {
  event.preventDefault();
  const fileInput = document.getElementById("docFileInput");
  const file = fileInput.files && fileInput.files[0];
  if (!file || !activeDossierPropertyId) return;

  const docType = document.getElementById("docTypeSelect").value;
  const reader = new FileReader();
  reader.onload = async () => {
    if (useMysqlBackend) {
      try {
        await callApi("upload_document", {
          propertyId: activeDossierPropertyId,
          docType,
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          fileSize: file.size,
          contentBase64: reader.result,
        });
        await loadPortalData();
        openPropertyDossier(activeDossierPropertyId);
        document.getElementById("uploadDocForm").reset();
        showToast("Document uploaded to server.", "success");
        return;
      } catch (err) {
        showToast(err.message, "error");
        return;
      }
    }

    const allProps = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
    const idx = allProps.findIndex((p) => p.id === activeDossierPropertyId);
    if (idx !== -1) {
      allProps[idx].documents = allProps[idx].documents || [];
      allProps[idx].documents.unshift({
        doc_type: docType,
        file_name: file.name,
        mime_type: file.type,
        file_size: file.size,
        uploaded_by: currentUser.username,
        uploaded_at: new Date().toISOString().slice(0, 10),
      });
      saveJsonStorage(STORAGE_KEYS.PROPS, allProps);
      appendLocalAudit("UPLOAD_DOCUMENT", "property", activeDossierPropertyId, `Uploaded ${docType}: ${file.name}`);
      await loadPortalData();
      openPropertyDossier(activeDossierPropertyId);
      document.getElementById("uploadDocForm").reset();
      showToast("Document attached to property dossier.", "success");
    }
  };
  reader.readAsDataURL(file);
}

// ==========================================================================
// 8. PAYMENT GATEWAY SANDBOX, LOOKUP & OFFICIAL RECEIPT
// ==========================================================================
function renderPaymentsSection() {
  const unpaid = properties.filter((p) => p.status !== "Paid");
  document.getElementById("quickPendingList").innerHTML = unpaid.length
    ? unpaid.map((p) => `
        <div class="quick-due-item">
          <div>
            <strong>${escapeHtml(p.id)}</strong> — ${escapeHtml(p.ownerName)}
            <span class="sub-cell">${escapeHtml(p.status)} &bull; Due: ${formatINR(p.tax.totalTax)}</span>
          </div>
          <button type="button" class="btn btn-sm btn-success" data-pay-id="${escapeHtml(p.id)}">Pay Now</button>
        </div>
      `).join("")
    : `<p class="muted">All properties are paid up to date.</p>`;

  const paidList = properties.filter((p) => p.status === "Paid");
  const canReconcile = hasRole(["super_admin", "municipal_officer", "cashier"]);
  const canRequestRefund = hasRole(["super_admin", "municipal_officer", "cashier", "citizen"]);
  const pState = TABLE_STATE.payments;
  const sortedPaid = sortByKey(paidList, pState.sortKey, pState.sortDir, (p, k) => {
    if (k === "amount") return Number(p.tax ? p.tax.totalTax : 0);
    if (k === "reconciliationStatus") return p.reconciliationStatus || "Pending";
    return p[k] || "";
  });
  updateSortIndicators("payments");
  const pgPay = paginateRows(sortedPaid, pState);
  renderPaginationBar("paymentsPaginationBar", "payments", pgPay, renderPaymentsSection);

  document.getElementById("paymentHistoryBody").innerHTML = pgPay.slice.length
    ? pgPay.slice.map((p) => {
        const reconStatus = p.reconciliationStatus || "Pending";
        const reconBadge = reconStatus === "Reconciled"
          ? `<span class="badge badge-paid">${escapeHtml(t("reconReconciled"))}</span>`
          : reconStatus === "Discrepancy"
            ? `<span class="badge badge-overdue">${escapeHtml(t("reconDiscrepancy"))}</span>`
            : `<span class="badge badge-pending">${escapeHtml(t("pendingStatus"))}</span>`;
        const reconBtn = (canReconcile && reconStatus !== "Reconciled")
          ? `<button type="button" class="btn btn-sm btn-success" data-recon-rcpt="${escapeHtml(p.receiptNo || "")}" data-recon-prop="${escapeHtml(p.id)}">${escapeHtml(t("reconcileBtn"))}</button>`
          : "";
        const hasExistingRefund = refunds.some((r) => r.receipt_no === p.receiptNo && ["Submitted", "Under Review", "Approved", "Refunded"].includes(r.status));
        const refundBtn = (canRequestRefund && p.receiptNo && !hasExistingRefund)
          ? `<button type="button" class="btn btn-sm btn-outline-danger" data-refund-rcpt="${escapeHtml(p.receiptNo)}" data-refund-prop="${escapeHtml(p.id)}" data-refund-amt="${p.tax.totalTax}">${escapeHtml(t("refundBtn"))}</button>`
          : "";

        return `
        <tr>
          <td><strong>${escapeHtml(p.receiptNo || "-")}</strong></td>
          <td><code>${escapeHtml(p.transactionId || "-")}</code></td>
          <td>${escapeHtml(p.id)} — ${escapeHtml(p.ownerName)}</td>
          <td>${escapeHtml(p.paymentMethod || "-")}</td>
          <td><strong>${formatINR(p.tax.totalTax)}</strong></td>
          <td>${escapeHtml(p.paymentDate || "-")}</td>
          <td>${reconBadge}</td>
          <td>
            <div class="action-group">
              <button type="button" class="btn btn-sm btn-primary" data-rcpt-id="${escapeHtml(p.id)}">${escapeHtml(t("receiptShortBtn"))}</button>
              ${reconBtn}
              ${refundBtn}
            </div>
          </td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="8" class="empty-state">No payment transactions recorded yet.</td></tr>`;

  renderRefundsTable();
}

function renderRefundsTable() {
  const tbody = document.getElementById("refundsTableBody");
  if (!tbody) return;
  const canProcess = hasRole(["super_admin", "municipal_officer", "cashier"]);
  tbody.innerHTML = refunds.length
    ? refunds.map((r) => {
        const bCls = (r.status === "Refunded" || r.status === "Approved") ? "badge-paid" : r.status === "Rejected" ? "badge-overdue" : "badge-pending";
        const canAction = canProcess && !["Rejected", "Refunded"].includes(r.status);
        return `
          <tr>
            <td><strong>${escapeHtml(r.refund_no)}</strong><span class="sub-cell">${escapeHtml(r.created_at || "")}</span></td>
            <td><strong>${escapeHtml(r.receipt_no || "-")}</strong><span class="sub-cell">${escapeHtml(r.property_code)}</span></td>
            <td><strong>${formatINR(r.amount)}</strong></td>
            <td>${escapeHtml(r.reason)}<span class="sub-cell">${escapeHtml(r.officer_remarks || "")}</span></td>
            <td><span class="badge ${bCls}">${escapeHtml(r.status)}</span></td>
            <td>${canAction ? `<button type="button" class="btn btn-sm btn-outline" data-process-refund="${escapeHtml(r.refund_no)}">${escapeHtml(t("processBtn"))}</button>` : "-"}</td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="6" class="empty-state">No refund requests submitted.</td></tr>`;
}

function handleLookupSubmit(event) {
  event.preventDefault();
  const code = document.getElementById("lookupPropertyCode").value.trim().toUpperCase();
  const prop = properties.find((p) => p.id.toUpperCase() === code);
  const box = document.getElementById("lookupResultBox");
  box.classList.remove("hidden");

  if (!prop) {
    box.innerHTML = `<p class="auth-alert" style="margin:0;">Property <strong>${escapeHtml(code)}</strong> not found in your authorized records.</p>`;
    return;
  }

  box.innerHTML = `
    <p><strong>${escapeHtml(prop.id)}</strong> — ${escapeHtml(prop.ownerName)} (${escapeHtml(prop.ward)})</p>
    <p><strong>Address:</strong> ${escapeHtml(prop.address)}</p>
    <p><strong>Base Tax:</strong> ${formatINR(prop.tax.netBaseTax)} | <strong>Rebate:</strong> ${formatINR(prop.tax.rebate + (prop.tax.exemptionDiscount || 0))} | <strong>Penalty:</strong> ${formatINR(prop.tax.penalty || 0)}</p>
    <p style="margin: 6px 0 10px;"><strong>Outstanding Balance:</strong> <strong>${prop.status === "Paid" ? "₹0 (Paid)" : formatINR(prop.tax.totalTax)}</strong></p>
    ${prop.status === "Paid"
      ? `<button type="button" class="btn btn-sm btn-primary" data-rcpt-id="${escapeHtml(prop.id)}">View Official Receipt</button>`
      : `<button type="button" class="btn btn-sm btn-success" data-pay-id="${escapeHtml(prop.id)}">Proceed to Verified Sandbox Payment</button>`}
  `;
}

function openPaymentModal(propertyId) {
  const prop = properties.find((p) => p.id === propertyId);
  if (!prop) return;
  document.getElementById("payPropertyId").value = prop.id;
  document.getElementById("sandboxOtpInput").value = "";
  document.getElementById("payerRemarks").value = "";

  const counterOption = document.querySelector('#gatewayMode option[value="counter"]');
  const canCounter = hasRole(["super_admin", "municipal_officer", "cashier"]);
  counterOption.disabled = !canCounter;
  if (!canCounter) document.getElementById("gatewayMode").value = "sandbox";
  toggleSandboxOtpField();

  document.getElementById("paymentSummary").innerHTML = `
    <p><strong>Property ID:</strong> ${escapeHtml(prop.id)} &bull; <strong>Owner:</strong> ${escapeHtml(prop.ownerName)}</p>
    <p><strong>Base + Cesses:</strong> ${formatINR(prop.tax.totalTax - (prop.tax.penalty || 0))} | <strong>Penalty:</strong> ${formatINR(prop.tax.penalty || 0)} | <strong>Rebate:</strong> ${formatINR(prop.tax.rebate + (prop.tax.exemptionDiscount || 0))}</p>
    <p><strong>Total Payable:</strong> <strong>${formatINR(prop.tax.totalTax)}</strong></p>
  `;
  document.getElementById("paymentModal").classList.remove("hidden");
}

function toggleSandboxOtpField() {
  const isSandbox = document.getElementById("gatewayMode").value === "sandbox";
  document.getElementById("sandboxOtpGroup").classList.toggle("hidden", !isSandbox);
  document.getElementById("sandboxOtpInput").required = isSandbox;
}

async function handlePaymentSubmit(event) {
  event.preventDefault();
  const propertyId = document.getElementById("payPropertyId").value;
  const gatewayMode = document.getElementById("gatewayMode").value;
  const paymentMethod = document.getElementById("paymentMethod").value;
  const sandboxOtp = document.getElementById("sandboxOtpInput").value.trim();
  const remarks = document.getElementById("payerRemarks").value.trim() || "Verified payment";
  const expectedOtp = (window.APP_CONFIG && window.APP_CONFIG.SANDBOX_TEST_OTP) || "1234";

  if (gatewayMode === "sandbox" && sandboxOtp !== expectedOtp) {
    if (!useMysqlBackend) {
      appendLocalPaymentAttempt(propertyId, null, gatewayMode, paymentMethod, 0, "Failed", "Invalid sandbox OTP verification");
    }
    showToast(`Payment verification failed. Enter sandbox OTP ${expectedOtp}.`, "error");
    return;
  }

  if (useMysqlBackend) {
    try {
      const res = await callApi("pay_tax", { id: propertyId, gatewayMode, paymentMethod, sandboxOtp, remarks });
      document.getElementById("paymentModal").classList.add("hidden");
      await loadPortalData();
      showToast(`Verified payment complete! Receipt ${res.receiptNo}`, "success");
      openReceiptModal(propertyId);
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const allProps = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
  const idx = allProps.findIndex((p) => p.id === propertyId);
  if (idx === -1) return;
  if (allProps[idx].status === "Paid") {
    appendLocalPaymentAttempt(propertyId, null, gatewayMode, paymentMethod, allProps[idx].tax.totalTax, "Duplicate Blocked", "Duplicate payment attempted on paid cycle");
    showToast("Property tax is already paid for this cycle.", "error");
    return;
  }

  const receiptNo = `RCPT-2026-${Math.floor(10000 + Math.random() * 90000)}`;
  const txnId = `TXN-${gatewayMode === "counter" ? "CTR" : "SBX"}-${Date.now().toString().slice(-8)}`;
  const nowStr = new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
  const nowIso = new Date().toISOString().slice(0, 10);

  allProps[idx].status = "Paid";
  allProps[idx].receiptNo = receiptNo;
  allProps[idx].transactionId = txnId;
  allProps[idx].paymentMethod = paymentMethod;
  allProps[idx].paymentDate = nowStr;
  allProps[idx].paymentDateIso = nowIso;
  allProps[idx].remarks = remarks;
  allProps[idx].collectedBy = currentUser.username;
  allProps[idx].payments = allProps[idx].payments || [];
  allProps[idx].payments.unshift({
    receipt_no: receiptNo,
    transaction_id: txnId,
    assessment_year: allProps[idx].assessmentYear,
    amount: allProps[idx].tax.totalTax,
    payment_method: paymentMethod,
    gateway_mode: gatewayMode,
    paid_at: nowIso,
  });

  saveJsonStorage(STORAGE_KEYS.PROPS, allProps);
  appendLocalPaymentAttempt(propertyId, txnId, gatewayMode, paymentMethod, allProps[idx].tax.totalTax, "Verified", `Verified payment receipt ${receiptNo}`);
  addLocalNotification(allProps[idx].ownerUserId, "citizen", propertyId, "Payment Confirmation", `Payment ${formatINR(allProps[idx].tax.totalTax)} verified. Receipt ${receiptNo} issued.`);
  appendLocalAudit("PAYMENT_VERIFIED", "payment", receiptNo, `Verified payment ${formatINR(allProps[idx].tax.totalTax)} for ${propertyId}`);
  document.getElementById("paymentModal").classList.add("hidden");
  await loadPortalData();
  showToast(`Verified payment confirmed! Receipt ${receiptNo}`, "success");
  openReceiptModal(propertyId);
}

function openReceiptModal(propertyId) {
  const prop = properties.find((p) => p.id === propertyId);
  if (!prop) return;
  const totalRebate = (prop.tax.rebate || 0) + (prop.tax.earlyRebate || 0) + (prop.tax.exemptionDiscount || 0);
  const verifyCode = prop.verificationHash
    ? prop.verificationHash
    : `${prop.receiptNo || "RCPT"}|${prop.id}|${prop.tax.totalTax}`;
  const jurTitle = prop.jurisdictionName || prop.tax.jurisdictionName || taxRules.municipalityName;
  const rcptMethod = prop.assessmentMethod || prop.tax.assessmentMethod || "UAV";
  const rcptVer = prop.versionCode || prop.tax.versionCode || "DEMO-UAV-v1";
  const rcptCesses = (prop.tax.cessBreakdown && prop.tax.cessBreakdown.length)
    ? prop.tax.cessBreakdown.reduce((s, c) => s + Number(c.amount || 0), 0)
    : ((prop.tax.waterCess || 0) + (prop.tax.fireCess || 0));

  document.getElementById("receiptContent").innerHTML = `
    <div class="receipt-head">
      <h4>${escapeHtml(jurTitle)}</h4>
      <p>Official Digital House Tax Payment Receipt (${escapeHtml(rcptMethod)} &bull; <code>${escapeHtml(rcptVer)}</code>)</p>
    </div>
    <div class="receipt-meta">
      <div><strong>Receipt Number:</strong> ${escapeHtml(prop.receiptNo || "N/A")}</div>
      <div><strong>Transaction ID:</strong> ${escapeHtml(prop.transactionId || "N/A")}</div>
      <div><strong>Property ID:</strong> ${escapeHtml(prop.id)}</div>
      <div><strong>Assessment Year:</strong> ${escapeHtml(prop.assessmentYear)}</div>
      <div><strong>Taxpayer Name:</strong> ${escapeHtml(prop.ownerName)}</div>
      <div><strong>Ward &amp; Zone:</strong> ${escapeHtml(prop.ward)} (${escapeHtml(prop.zone || "")})</div>
      <div><strong>Payment Method:</strong> ${escapeHtml(prop.paymentMethod || "N/A")}</div>
      <div><strong>Payment Date:</strong> ${escapeHtml(prop.paymentDate || "N/A")}</div>
    </div>
    <p style="font-size:0.85rem;margin-bottom:12px;">
      <strong>Property Address:</strong> ${escapeHtml(prop.address)} (${escapeHtml(prop.propertyType)}, ${Number(prop.areaSqFt)} sq.ft, ${Number(prop.floors)} floor(s))
    </p>
    <table class="receipt-table">
      <thead><tr><th>Assessment &amp; Payment Component</th><th style="text-align:right;">Amount (INR)</th></tr></thead>
      <tbody>
        <tr><td>Gross Base Tax</td><td style="text-align:right;">${formatINR(prop.tax.grossBaseTax)}</td></tr>
        <tr><td>Less: Rebates &amp; Exemptions</td><td style="text-align:right;">- ${formatINR(totalRebate)}</td></tr>
        <tr><td>Net Base Tax + Municipal Cesses</td><td style="text-align:right;">${formatINR(prop.tax.netBaseTax + rcptCesses)}</td></tr>
        <tr><td>Add: Late Fee / Penalty</td><td style="text-align:right;">+ ${formatINR(prop.tax.penalty || 0)}</td></tr>
        <tr><th>Total Paid</th><th style="text-align:right;">${formatINR(prop.tax.totalTax)}</th></tr>
      </tbody>
    </table>
    <div class="receipt-stamp">
      <div>
        <div><strong>Digital Verification Reference:</strong> <code>${escapeHtml(verifyCode)}</code></div>
        <div>Authorized Digital Verification Placeholder &bull; Prototype Official Municipal Receipt</div>
      </div>
      <div class="paid-seal">VERIFIED PAID</div>
    </div>
  `;
  document.getElementById("receiptModal").classList.remove("hidden");
}

// ==========================================================================
// 9. CONFIGURABLE TAX ENGINE
// ==========================================================================
function populateTaxEngineForm() {
  const { jur, ver } = resolveJurisdictionRule(selectedEngineJurisdictionId);
  const cfg = ver.config || {};
  const cesses = cfg.cesses || [];

  document.getElementById("ruleMunicipalityName").value = jur.ulb_name || taxRules.municipalityName;
  if (document.getElementById("ruleAssessmentMethod")) {
    document.getElementById("ruleAssessmentMethod").value = ver.assessment_method || cfg.methodology || "UAV";
  }
  if (document.getElementById("ruleVersionCode")) {
    const baseVer = ver.version_code || "RULE-v1";
    document.getElementById("ruleVersionCode").value = baseVer;
  }
  if (document.getElementById("ruleAssessmentYear")) {
    document.getElementById("ruleAssessmentYear").value = ver.assessment_year || "2026-27";
  }
  if (document.getElementById("ruleEffectiveFrom")) {
    document.getElementById("ruleEffectiveFrom").value = ver.effective_from || "2026-04-01";
  }
  if (document.getElementById("ruleSourceType")) {
    document.getElementById("ruleSourceType").value = ver.rule_source_type || "DEMO_PRESET";
  }
  if (document.getElementById("ruleSourceCitation")) {
    document.getElementById("ruleSourceCitation").value = ver.source_citation || "";
  }

  document.getElementById("rateResidential").value = (cfg.usageRates && cfg.usageRates.Residential) ?? taxRules.usageRates.Residential;
  document.getElementById("rateMixed").value = (cfg.usageRates && cfg.usageRates["Mixed Use"]) ?? taxRules.usageRates["Mixed Use"];
  document.getElementById("rateCommercial").value = (cfg.usageRates && cfg.usageRates.Commercial) ?? taxRules.usageRates.Commercial;
  document.getElementById("rateIndustrial").value = (cfg.usageRates && cfg.usageRates.Industrial) ?? taxRules.usageRates.Industrial;
  document.getElementById("multRcc").value = (cfg.constructionMultipliers && cfg.constructionMultipliers.RCC) ?? taxRules.constructionMultipliers.RCC;
  document.getElementById("multSemi").value = (cfg.constructionMultipliers && cfg.constructionMultipliers["Semi-Pucca"]) ?? taxRules.constructionMultipliers["Semi-Pucca"];
  document.getElementById("multKutcha").value = (cfg.constructionMultipliers && cfg.constructionMultipliers.Kutcha) ?? taxRules.constructionMultipliers.Kutcha;
  document.getElementById("floorIncPct").value = cfg.floorIncrementPct ?? taxRules.floorIncrementPct;
  document.getElementById("waterCessPct").value = cesses[0] ? cesses[0].pct : taxRules.waterCessPct;
  document.getElementById("fireCessPct").value = cesses[1] ? cesses[1].pct : (cesses[0] ? 0 : taxRules.fireCessPct);
  document.getElementById("selfRebatePct").value = cfg.selfOccupiedRebatePct ?? taxRules.selfOccupiedRebatePct;
  document.getElementById("latePenaltyPct").value = cfg.latePenaltyPctPerMonth ?? taxRules.latePenaltyPctPerMonth;
  if (document.getElementById("uavMonthsFactor")) document.getElementById("uavMonthsFactor").value = cfg.uavMonthsFactor ?? 1;
  if (document.getElementById("taxOnAnnualValRes")) {
    document.getElementById("taxOnAnnualValRes").value = (cfg.taxOnAnnualValuePct && cfg.taxOnAnnualValuePct.Residential) ?? 100;
  }
  if (document.getElementById("depPerYearPct")) document.getElementById("depPerYearPct").value = cfg.depreciationPerYearPct ?? 0;
  if (document.getElementById("arvRepairPct")) document.getElementById("arvRepairPct").value = cfg.arvStandardDeductionPct ?? 0;
  if (document.getElementById("earlyRebatePct")) document.getElementById("earlyRebatePct").value = cfg.earlyRebatePct ?? 0;
  if (document.getElementById("earlyRebateDeadline")) document.getElementById("earlyRebateDeadline").value = cfg.earlyRebateDeadline || "2026-05-31";
  document.getElementById("ruleDueDate").value = cfg.assessmentDueDate || taxRules.assessmentDueDate || "2026-06-30";

  const summaryEl = document.getElementById("engineRuleSummary");
  if (summaryEl) {
    summaryEl.innerHTML = `
      <span class="badge">${escapeHtml(ver.assessment_method || "UAV")}</span>
      <code>${escapeHtml(ver.version_code)}</code>
      ${getRuleSourceBadgeHtml(ver.rule_source_type)}
      <span class="muted" style="margin:0;font-size:0.78rem;">${escapeHtml(jur.governing_act || "")} &bull; ${escapeHtml(ver.source_citation || "")}</span>
    `;
  }
  renderRuleVersionsTable(jur);
}

function renderRuleVersionsTable(jur) {
  const tbody = document.getElementById("ruleVersionsTableBody");
  if (!tbody || !jur) return;
  const vers = jur.versions || [];
  const canEdit = hasRole(["super_admin", "municipal_officer"]);
  tbody.innerHTML = vers.length
    ? vers.map((v) => {
        const isActive = Number(v.is_active) === 1;
        return `
          <tr>
            <td><strong>${escapeHtml(v.version_code)}</strong><span class="sub-cell">${escapeHtml(v.assessment_year || "2026-27")}</span></td>
            <td><span class="badge">${escapeHtml(v.assessment_method)}</span></td>
            <td>${escapeHtml(v.effective_from || "-")} &rarr; ${escapeHtml(v.effective_to || "Current")}</td>
            <td>${getRuleSourceBadgeHtml(v.rule_source_type)}<span class="sub-cell">${escapeHtml(v.source_citation || "")}</span></td>
            <td><span class="badge ${isActive ? "badge-paid" : "badge-pending"}">${isActive ? "Active" : "Historical"}</span></td>
            <td>${canEdit && !isActive ? `<button type="button" class="btn btn-sm btn-outline" data-activate-ver="${v.id}">Activate</button>` : (isActive ? "In Use" : "-")}</td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="6" class="empty-state">No rule versions recorded.</td></tr>`;
}

async function handleSaveTaxRules(event) {
  event.preventDefault();
  if (!hasRole(["super_admin", "municipal_officer"])) {
    showToast("Only Super Administrators and Municipal Officers can modify tax rules.", "error");
    return;
  }

  const { jur, ver } = resolveJurisdictionRule(selectedEngineJurisdictionId);
  const existingCfg = ver.config || {};
  const method = document.getElementById("ruleAssessmentMethod") ? document.getElementById("ruleAssessmentMethod").value : (ver.assessment_method || "UAV");
  const baseTaxPctRes = Number((document.getElementById("taxOnAnnualValRes") && document.getElementById("taxOnAnnualValRes").value) || 100);
  const prevCesses = Array.isArray(existingCfg.cesses) ? existingCfg.cesses : [];
  const cess1Pct = Number(document.getElementById("waterCessPct").value);
  const cess2Pct = Number(document.getElementById("fireCessPct").value);
  const cesses = [
    { name: (prevCesses[0] && prevCesses[0].name) || "Primary Municipal Cess", pct: cess1Pct },
  ];
  if (cess2Pct > 0 || prevCesses[1]) {
    cesses.push({ name: (prevCesses[1] && prevCesses[1].name) || "Secondary Municipal Cess", pct: cess2Pct });
  }
  if (prevCesses[2]) cesses.push(prevCesses[2]);

  const versionCodeRaw = (document.getElementById("ruleVersionCode") && document.getElementById("ruleVersionCode").value.trim()) || "";
  const versionCode = (versionCodeRaw && versionCodeRaw !== ver.version_code)
    ? versionCodeRaw
    : `${jur.jurisdiction_code || method}-v${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${Math.floor(10 + Math.random() * 89)}`;
  const sourceType = (document.getElementById("ruleSourceType") && document.getElementById("ruleSourceType").value) || "DEMO_PRESET";
  const sourceCitation = (document.getElementById("ruleSourceCitation") && document.getElementById("ruleSourceCitation").value.trim())
    || "Administrator configured rule version — verify against official notification";
  const assessmentYear = (document.getElementById("ruleAssessmentYear") && document.getElementById("ruleAssessmentYear").value.trim()) || "2026-27";
  const effectiveFrom = (document.getElementById("ruleEffectiveFrom") && document.getElementById("ruleEffectiveFrom").value) || new Date().toISOString().slice(0, 10);

  const config = {
    ...existingCfg,
    methodology: method,
    uavMonthsFactor: Number((document.getElementById("uavMonthsFactor") && document.getElementById("uavMonthsFactor").value) || 1),
    taxOnAnnualValuePct: {
      ...(existingCfg.taxOnAnnualValuePct || {}),
      Residential: baseTaxPctRes,
      "Mixed Use": existingCfg.taxOnAnnualValuePct ? (existingCfg.taxOnAnnualValuePct["Mixed Use"] ?? baseTaxPctRes) : baseTaxPctRes,
      Commercial: existingCfg.taxOnAnnualValuePct ? (existingCfg.taxOnAnnualValuePct.Commercial ?? baseTaxPctRes) : baseTaxPctRes,
      Industrial: existingCfg.taxOnAnnualValuePct ? (existingCfg.taxOnAnnualValuePct.Industrial ?? baseTaxPctRes) : baseTaxPctRes,
    },
    usageRates: {
      Residential: Number(document.getElementById("rateResidential").value),
      "Mixed Use": Number(document.getElementById("rateMixed").value),
      Commercial: Number(document.getElementById("rateCommercial").value),
      Industrial: Number(document.getElementById("rateIndustrial").value),
    },
    constructionMultipliers: {
      RCC: Number(document.getElementById("multRcc").value),
      "Semi-Pucca": Number(document.getElementById("multSemi").value),
      Kutcha: Number(document.getElementById("multKutcha").value),
    },
    floorIncrementPct: Number(document.getElementById("floorIncPct").value),
    depreciationPerYearPct: Number((document.getElementById("depPerYearPct") && document.getElementById("depPerYearPct").value) || 0),
    arvStandardDeductionPct: Number((document.getElementById("arvRepairPct") && document.getElementById("arvRepairPct").value) || 0),
    selfOccupiedRebatePct: Number(document.getElementById("selfRebatePct").value),
    earlyRebatePct: Number((document.getElementById("earlyRebatePct") && document.getElementById("earlyRebatePct").value) || 0),
    earlyRebateDeadline: (document.getElementById("earlyRebateDeadline") && document.getElementById("earlyRebateDeadline").value) || "2026-05-31",
    latePenaltyPctPerMonth: Number(document.getElementById("latePenaltyPct").value),
    assessmentDueDate: document.getElementById("ruleDueDate").value,
    cesses,
  };

  if (useMysqlBackend) {
    try {
      const res = await callApi("save_rule_version", {
        jurisdictionId: jur.id,
        versionCode,
        assessmentMethod: method,
        ruleSourceType: sourceType,
        sourceCitation,
        assessmentYear,
        effectiveFrom,
        config,
      });
      await loadPortalData();
      showToast(`Rule version ${res.versionCode} saved & activated in MySQL.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const allJurs = loadJsonStorage(STORAGE_KEYS.JURISDICTIONS, getDefaultJurisdictions);
  const jIdx = allJurs.findIndex((item) => Number(item.id) === Number(jur.id));
  if (jIdx !== -1) {
    (allJurs[jIdx].versions || []).forEach((v) => {
      if (Number(v.is_active) === 1) {
        v.is_active = 0;
        v.effective_to = effectiveFrom;
      }
    });
    allJurs[jIdx].versions.unshift({
      id: Date.now(),
      jurisdiction_id: jur.id,
      version_code: versionCode,
      assessment_method: method,
      rule_source_type: sourceType,
      source_citation: sourceCitation,
      assessment_year: assessmentYear,
      effective_from: effectiveFrom,
      effective_to: null,
      is_active: 1,
      config,
    });
    saveJsonStorage(STORAGE_KEYS.JURISDICTIONS, allJurs);
  }
  if (Number(jur.id) === 1) {
    taxRules = {
      municipalityName: document.getElementById("ruleMunicipalityName").value.trim(),
      usageRates: config.usageRates,
      constructionMultipliers: config.constructionMultipliers,
      floorIncrementPct: config.floorIncrementPct,
      waterCessPct: cess1Pct,
      fireCessPct: cess2Pct,
      selfOccupiedRebatePct: config.selfOccupiedRebatePct,
      latePenaltyPctPerMonth: config.latePenaltyPctPerMonth,
      assessmentDueDate: config.assessmentDueDate,
    };
    saveJsonStorage(STORAGE_KEYS.RULES, taxRules);
  }
  appendLocalAudit("SAVE_RULE_VERSION", "tax_rule_versions", versionCode, `Saved ${method} rule version ${versionCode} for ${jur.jurisdiction_code}`);
  await loadPortalData();
  showToast(`Versioned rules ${versionCode} saved & activated.`, "success");
}

async function handleNewJurisdictionSubmit(event) {
  event.preventDefault();
  if (!hasRole(["super_admin", "municipal_officer"])) {
    showToast("Only Super Administrators and Municipal Officers can onboard jurisdictions.", "error");
    return;
  }
  const payload = {
    jurisdictionCode: document.getElementById("newJurCode").value.trim().toUpperCase(),
    stateName: document.getElementById("newJurState").value.trim(),
    cityName: document.getElementById("newJurCity").value.trim(),
    ulbName: document.getElementById("newJurName").value.trim(),
    ulbType: document.getElementById("newJurType").value,
    governingAct: document.getElementById("newJurAct").value.trim(),
    assessmentMethod: document.getElementById("newJurMethod").value,
    defaultZoneName: document.getElementById("newJurZone").value.trim(),
    defaultWardName: document.getElementById("newJurWard").value.trim(),
  };

  if (useMysqlBackend) {
    try {
      const res = await callApi("save_jurisdiction", payload);
      selectedEngineJurisdictionId = res.jurisdictionId || selectedEngineJurisdictionId;
      document.getElementById("newJurisdictionForm").reset();
      document.getElementById("newJurisdictionForm").classList.add("hidden");
      await loadPortalData();
      showToast(`Municipality ${payload.ulbName} onboarded in MySQL.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const allJurs = loadJsonStorage(STORAGE_KEYS.JURISDICTIONS, getDefaultJurisdictions);
  const newId = allJurs.reduce((m, j) => Math.max(m, Number(j.id) || 0), 0) + 1;
  allJurs.push({
    id: newId,
    jurisdiction_code: payload.jurisdictionCode,
    state_name: payload.stateName,
    city_name: payload.cityName,
    ulb_name: payload.ulbName,
    ulb_type: payload.ulbType,
    governing_act: payload.governingAct,
    zones: [{ zone_code: `${payload.jurisdictionCode}-Z1`, zone_name: payload.defaultZoneName, zone_multiplier: 1.0 }],
    versions: [{
      id: Date.now(),
      jurisdiction_id: newId,
      version_code: `${payload.jurisdictionCode}-v1`,
      assessment_method: payload.assessmentMethod,
      rule_source_type: "DEMO_PRESET",
      source_citation: "Starter Demo Preset — configure official municipal schedule",
      assessment_year: "2026-27",
      effective_from: new Date().toISOString().slice(0, 10),
      effective_to: null,
      is_active: 1,
      config: {
        methodology: payload.assessmentMethod,
        uavMonthsFactor: payload.assessmentMethod === "ARV" ? 12 : 1,
        taxOnAnnualValuePct: { Residential: 100, "Mixed Use": 100, Commercial: 100, Industrial: 100 },
        usageRates: { Residential: 2.5, "Mixed Use": 4.0, Commercial: 6.0, Industrial: 7.5 },
        constructionMultipliers: { RCC: 1.2, "Semi-Pucca": 1.0, Kutcha: 0.7 },
        floorIncrementPct: 10,
        depreciationPerYearPct: 0,
        maxDepreciationCapPct: 0,
        arvStandardDeductionPct: payload.assessmentMethod === "ARV" ? 10 : 0,
        defaultMonthlyRentPerSqFt: 15,
        defaultGuidanceValuePerSqFt: 6000,
        selfOccupiedRateFactor: 1.0,
        selfOccupiedRebatePct: 10,
        earlyRebatePct: 0,
        earlyRebateDeadline: "2026-05-31",
        latePenaltyPctPerMonth: 2,
        maxPenaltyMonths: 12,
        assessmentDueDate: "2026-06-30",
        cesses: [{ name: "Municipal Services Cess (Template)", pct: 10 }],
      },
    }],
  });
  saveJsonStorage(STORAGE_KEYS.JURISDICTIONS, allJurs);
  const allWards = loadJsonStorage(STORAGE_KEYS.WARDS, getDefaultWards);
  allWards.push({
    id: Date.now(),
    jurisdiction_id: newId,
    ward_code: `${payload.jurisdictionCode.slice(0, 10)}-W01`,
    ward_name: payload.defaultWardName,
    zone: payload.defaultZoneName,
    ward_multiplier: 1.0,
    assigned_inspector_id: null,
    inspector_username: null,
  });
  saveJsonStorage(STORAGE_KEYS.WARDS, allWards);
  selectedEngineJurisdictionId = newId;
  document.getElementById("newJurisdictionForm").reset();
  document.getElementById("newJurisdictionForm").classList.add("hidden");
  appendLocalAudit("SAVE_JURISDICTION", "jurisdiction", payload.jurisdictionCode, `Onboarded ${payload.ulbName}`);
  await loadPortalData();
  showToast(`Municipality ${payload.ulbName} onboarded.`, "success");
}

async function activateRuleVersion(verId) {
  if (!hasRole(["super_admin", "municipal_officer"])) return;
  if (useMysqlBackend) {
    try {
      await callApi("activate_rule_version", { versionId: Number(verId) });
      await loadPortalData();
      showToast("Rule version activated in MySQL.", "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }
  const allJurs = loadJsonStorage(STORAGE_KEYS.JURISDICTIONS, getDefaultJurisdictions);
  allJurs.forEach((j) => {
    if ((j.versions || []).some((v) => String(v.id) === String(verId))) {
      j.versions.forEach((v) => {
        v.is_active = String(v.id) === String(verId) ? 1 : 0;
        if (v.is_active === 1) v.effective_to = null;
      });
    }
  });
  saveJsonStorage(STORAGE_KEYS.JURISDICTIONS, allJurs);
  await loadPortalData();
  showToast("Historical rule version activated.", "success");
}

// ==========================================================================
// 10. GRIEVANCES, TAX CORRECTIONS & APPEALS
// ==========================================================================
function renderGrievancesTable() {
  const canResolve = hasRole(["super_admin", "municipal_officer", "tax_inspector"]);
  document.getElementById("grievancesTableBody").innerHTML = grievances.length
    ? grievances.map((g) => {
        const bCls = g.status === "Resolved" ? "badge-paid" : g.status === "Rejected" ? "badge-overdue" : "badge-pending";
        return `
          <tr>
            <td><strong>${escapeHtml(g.application_no)}</strong><span class="sub-cell">${escapeHtml(g.created_at || "")}</span></td>
            <td><strong>${escapeHtml(g.property_code)}</strong><span class="sub-cell">${escapeHtml(g.request_type)}</span></td>
            <td><strong>${escapeHtml(g.subject)}</strong><span class="sub-cell">${escapeHtml(g.officer_remarks || g.description)}</span></td>
            <td><span class="badge ${bCls}">${escapeHtml(g.status)}</span></td>
            <td>${canResolve ? `<button type="button" class="btn btn-sm btn-outline" data-review-app="${escapeHtml(g.application_no)}">${escapeHtml(t("reviewBtn"))}</button>` : "-"}</td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="5" class="empty-state">No grievances or appeals submitted.</td></tr>`;
}

async function handleGrievanceSubmit(event) {
  event.preventDefault();
  const payload = {
    requestType: document.getElementById("grievanceType").value,
    propertyCode: document.getElementById("grievancePropCode").value.trim().toUpperCase(),
    subject: document.getElementById("grievanceSubject").value.trim(),
    description: document.getElementById("grievanceDescription").value.trim(),
    preDepositAmount: Number((document.getElementById("grievancePreDeposit") && document.getElementById("grievancePreDeposit").value) || 0),
  };

  if (useMysqlBackend) {
    try {
      const res = await callApi("submit_grievance", payload);
      document.getElementById("grievanceForm").reset();
      await loadPortalData();
      showToast(`Application ${res.applicationNo} submitted.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const allProps = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
  const targetProp = allProps.find((p) => p.id.toUpperCase() === payload.propertyCode);
  if (!targetProp) {
    showToast("Property ID not found in municipal records.", "error");
    return;
  }
  if (hasRole(["citizen"]) && !properties.some((p) => p.id.toUpperCase() === payload.propertyCode)) {
    showToast("You can only submit grievances or appeals for your own properties.", "error");
    return;
  }

  const all = loadJsonStorage(STORAGE_KEYS.GRIEVANCES, createInitialGrievances);
  const appNo = `APP-2026-${Math.floor(1000 + Math.random() * 9000)}`;
  all.unshift({
    application_no: appNo,
    property_code: payload.propertyCode,
    applicant_name: currentUser.fullName || currentUser.username,
    request_type: payload.requestType,
    subject: payload.subject,
    description: payload.description,
    status: "Submitted",
    officer_remarks: "",
    created_at: new Date().toISOString().slice(0, 10),
  });
  saveJsonStorage(STORAGE_KEYS.GRIEVANCES, all);
  appendLocalAudit("SUBMIT_GRIEVANCE", "grievance", appNo, `Submitted ${payload.requestType} for ${payload.propertyCode}`);
  document.getElementById("grievanceForm").reset();
  await loadPortalData();
  showToast(`Application ${appNo} submitted for tracking.`, "success");
}

function getDefaultMunicipalNotices() {
  return [
    {
      notice_no: "SCN-2026-401", property_code: "HTX-2026-102",
      notice_type: "Show Cause Notice", subject: "Built-up Area Discrepancy Verification",
      notice_body: "Preliminary commercial area declaration (1800 sq.ft) flagged for Tax Inspector verification against building plan.",
      differential_amount: 0, issued_by: "municipal_officer", issued_date: "2026-05-19", due_date: "2026-06-15",
      taxpayer_reply: "", status: "Issued",
    },
  ];
}

function renderCitizenProfileCard() {
  const line = document.getElementById("profileSummaryLine");
  if (!line || !currentUser) return;
  line.textContent = `${currentUser.fullName || currentUser.username} (@${currentUser.username}) • ${currentUser.email || "No email"} • ${currentUser.phone || "No mobile"} • Role: ${ROLE_LABELS[currentUser.role] || currentUser.role}`;
}

async function handleProfileSubmit(event) {
  event.preventDefault();
  const payload = {
    fullName: document.getElementById("profFullName").value.trim(),
    phone: document.getElementById("profPhone").value.trim(),
    email: document.getElementById("profEmail").value.trim(),
    preferredLanguage: document.getElementById("profLang").value || "en",
  };
  if (useMysqlBackend) {
    try {
      const res = await callApi("update_profile", payload);
      if (res && res.user) currentUser = res.user;
      document.getElementById("profileForm").classList.add("hidden");
      document.getElementById("userDisplayName").textContent = currentUser.fullName || currentUser.username;
      if (payload.preferredLanguage !== currentLang) applyLanguage(payload.preferredLanguage);
      await loadPortalData();
      showToast("Profile updated in MySQL.", "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }
  currentUser.fullName = payload.fullName;
  currentUser.phone = payload.phone;
  currentUser.email = payload.email;
  currentUser.preferredLanguage = payload.preferredLanguage;
  const users = getLocalUsers();
  const idx = users.findIndex((u) => u.username === currentUser.username);
  if (idx !== -1) {
    users[idx] = { ...users[idx], ...payload };
    saveJsonStorage(STORAGE_KEYS.USERS, users);
  }
  saveJsonStorage(STORAGE_KEYS.SESSION, currentUser);
  document.getElementById("profileForm").classList.add("hidden");
  document.getElementById("userDisplayName").textContent = currentUser.fullName || currentUser.username;
  if (payload.preferredLanguage !== currentLang) applyLanguage(payload.preferredLanguage);
  await loadPortalData();
  showToast("Profile updated.", "success");
}

function renderTaxDemandsTable() {
  const tbody = document.getElementById("taxDemandsTableBody");
  if (!tbody) return;
  tbody.innerHTML = taxDemands.length
    ? taxDemands.map((d) => {
        const bCls = d.status === "Paid" ? "badge-paid" : d.status === "Overdue" ? "badge-overdue" : "badge-pending";
        return `
          <tr>
            <td><strong>${escapeHtml(d.demand_no)}</strong><span class="sub-cell">AY ${escapeHtml(d.assessment_year)} &bull; Due ${escapeHtml(d.due_date || "-")}</span></td>
            <td><strong>${escapeHtml(d.property_code)}</strong><span class="sub-cell">${escapeHtml(d.ulb_name || "-")} (${escapeHtml(d.assessment_method || "UAV")})</span></td>
            <td>${formatINR(d.principal_amount)}<span class="sub-cell">Rebate: -${formatINR(d.rebate_amount)}</span></td>
            <td>${formatINR(Number(d.penalty_amount || 0) + Number(d.interest_amount || 0))}</td>
            <td><strong>${formatINR(d.net_demand_amount)}</strong><span class="sub-cell">Paid: ${formatINR(d.paid_amount)}</span></td>
            <td><span class="badge ${bCls}">${escapeHtml(translateStatusLabel(d.status))}</span></td>
          </tr>`;
      }).join("")
    : `<tr><td colspan="6" class="empty-state">No annual tax demands found.</td></tr>`;
}

function renderMutationsTable() {
  const tbody = document.getElementById("mutationsTableBody");
  if (!tbody) return;
  const canReview = hasRole(["super_admin", "municipal_officer"]);
  tbody.innerHTML = mutations.length
    ? mutations.map((m) => {
        const bCls = m.status === "Approved" ? "badge-paid" : m.status === "Rejected" ? "badge-overdue" : "badge-pending";
        const arrearsOk = Number(m.arrears_cleared) === 1;
        return `
          <tr>
            <td><strong>${escapeHtml(m.mutation_no)}</strong><span class="sub-cell">${escapeHtml(m.created_at || "")}</span></td>
            <td><strong>${escapeHtml(m.property_code)}</strong><span class="sub-cell">Deed: ${escapeHtml(m.deed_ref_no)}</span></td>
            <td>${escapeHtml(m.previous_owner)} &rarr; <strong>${escapeHtml(m.proposed_owner)}</strong><span class="sub-cell">${escapeHtml(m.officer_remarks || m.transfer_reason)}</span></td>
            <td><span class="badge ${arrearsOk ? "badge-paid" : "badge-overdue"}">${arrearsOk ? "Cleared" : "Dues Pending"}</span></td>
            <td><span class="badge ${bCls}">${escapeHtml(m.status)}</span></td>
            <td>${canReview && !["Approved", "Rejected"].includes(m.status) ? `<button type="button" class="btn btn-sm btn-outline" data-review-mut="${escapeHtml(m.mutation_no)}">${escapeHtml(t("reviewBtn"))}</button>` : "-"}</td>
          </tr>`;
      }).join("")
    : `<tr><td colspan="6" class="empty-state">No ownership mutation requests submitted.</td></tr>`;
}

async function handleMutationSubmit(event) {
  event.preventDefault();
  const payload = {
    propertyCode: document.getElementById("mutPropCode").value.trim().toUpperCase(),
    deedRefNo: document.getElementById("mutDeedRef").value.trim(),
    proposedOwner: document.getElementById("mutProposedOwner").value.trim(),
    proposedPhone: document.getElementById("mutProposedPhone").value.trim(),
    proposedEmail: document.getElementById("mutProposedEmail").value.trim(),
    transferReason: document.getElementById("mutReason").value.trim(),
  };

  if (useMysqlBackend) {
    try {
      const res = await callApi("submit_mutation", payload);
      document.getElementById("mutationForm").reset();
      await loadPortalData();
      showToast(`Mutation ${res.mutationNo} submitted.${res.arrearsCleared ? "" : " Note: Pending arrears must be paid before approval."}`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const allProps = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
  const prop = allProps.find((p) => p.id.toUpperCase() === payload.propertyCode);
  if (!prop) {
    showToast("Property not found.", "error");
    return;
  }
  if (hasRole(["citizen"]) && !properties.some((p) => p.id.toUpperCase() === payload.propertyCode)) {
    showToast("Citizens can only request mutation on their own properties.", "error");
    return;
  }
  const allMut = loadJsonStorage(STORAGE_KEYS.MUTATIONS, () => []);
  const mutNo = `MUT-2026-${Math.floor(1000 + Math.random() * 9000)}`;
  allMut.unshift({
    mutation_no: mutNo, property_code: payload.propertyCode,
    requested_by_username: currentUser.username,
    previous_owner: prop.ownerName, proposed_owner: payload.proposedOwner,
    proposed_phone: payload.proposedPhone, proposed_email: payload.proposedEmail,
    deed_ref_no: payload.deedRefNo, transfer_reason: payload.transferReason,
    arrears_cleared: prop.status === "Paid" ? 1 : 0, status: "Submitted", officer_remarks: "",
    created_at: new Date().toISOString().slice(0, 10),
  });
  saveJsonStorage(STORAGE_KEYS.MUTATIONS, allMut);
  appendLocalAudit("SUBMIT_MUTATION", "mutation", mutNo, `Mutation ${mutNo} for ${payload.propertyCode}`);
  document.getElementById("mutationForm").reset();
  await loadPortalData();
  showToast(`Mutation ${mutNo} submitted.`, "success");
}

function openMutationReviewModal(mutNo) {
  const m = mutations.find((item) => item.mutation_no === mutNo);
  if (!m) return;
  document.getElementById("mutRevNo").value = m.mutation_no;
  document.getElementById("mutRevStatus").value = m.status === "Submitted" ? "Under Review" : m.status;
  document.getElementById("mutRevRemarks").value = m.officer_remarks || "";
  document.getElementById("mutRevSummary").innerHTML = `
    <strong>${escapeHtml(m.mutation_no)}</strong> (${escapeHtml(m.property_code)}) &bull; Deed: <code>${escapeHtml(m.deed_ref_no)}</code><br/>
    ${escapeHtml(m.previous_owner)} &rarr; <strong>${escapeHtml(m.proposed_owner)}</strong> | Arrears: <strong>${Number(m.arrears_cleared) === 1 ? "Cleared" : "Dues Pending (Approval Blocked)"}</strong>
  `;
  document.getElementById("mutationReviewModal").classList.remove("hidden");
}

async function handleMutationReviewSubmit(event) {
  event.preventDefault();
  const mutationNo = document.getElementById("mutRevNo").value;
  const status = document.getElementById("mutRevStatus").value;
  const officerRemarks = document.getElementById("mutRevRemarks").value.trim();

  if (useMysqlBackend) {
    try {
      await callApi("review_mutation", { mutationNo, status, officerRemarks });
      document.getElementById("mutationReviewModal").classList.add("hidden");
      await loadPortalData();
      showToast(`Mutation ${mutationNo} updated to ${status}.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const allMut = loadJsonStorage(STORAGE_KEYS.MUTATIONS, () => []);
  const mIdx = allMut.findIndex((m) => m.mutation_no === mutationNo);
  if (mIdx !== -1) {
    const allProps = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
    const pIdx = allProps.findIndex((p) => p.id === allMut[mIdx].property_code);
    if (status === "Approved" && (pIdx === -1 || allProps[pIdx].status !== "Paid")) {
      showToast("Cannot approve ownership mutation: all property tax arrears must be cleared first.", "error");
      return;
    }
    if (status === "Approved" && pIdx !== -1) {
      const old = allProps[pIdx];
      old.ownershipHistory = old.ownershipHistory || [];
      old.ownershipHistory.unshift({
        previous_owner: old.ownerName, new_owner: allMut[mIdx].proposed_owner,
        transfer_reason: `${allMut[mIdx].transfer_reason} [Deed ${allMut[mIdx].deed_ref_no}]`,
        changed_by: currentUser.username, changed_at: new Date().toISOString().slice(0, 10),
      });
      old.ownerName = allMut[mIdx].proposed_owner;
      if (allMut[mIdx].proposed_phone) old.phone = allMut[mIdx].proposed_phone;
      if (allMut[mIdx].proposed_email) old.email = allMut[mIdx].proposed_email;
      saveJsonStorage(STORAGE_KEYS.PROPS, allProps);
    }
    allMut[mIdx].status = status;
    allMut[mIdx].officer_remarks = officerRemarks;
    saveJsonStorage(STORAGE_KEYS.MUTATIONS, allMut);
  }
  document.getElementById("mutationReviewModal").classList.add("hidden");
  await loadPortalData();
  showToast(`Mutation ${mutationNo} updated to ${status}.`, "success");
}

function renderMunicipalNoticesTable() {
  const tbody = document.getElementById("municipalNoticesBody");
  if (!tbody) return;
  const isOfficer = hasRole(["super_admin", "municipal_officer"]);
  const issueBtn = document.getElementById("openIssueNoticeModalBtn");
  if (issueBtn) issueBtn.classList.toggle("hidden", !isOfficer);
  tbody.innerHTML = municipalNotices.length
    ? municipalNotices.map((mn) => {
        const bCls = mn.status === "Resolved" ? "badge-paid" : mn.status === "Escalated" ? "badge-overdue" : "badge-pending";
        const canReply = !["Resolved"].includes(mn.status);
        const officerBtns = (isOfficer && mn.status !== "Resolved")
          ? `<button type="button" class="btn btn-sm btn-success" data-resolve-notice="${escapeHtml(mn.notice_no)}" data-notice-status="Resolved">Resolve</button> <button type="button" class="btn btn-sm btn-outline-danger" data-resolve-notice="${escapeHtml(mn.notice_no)}" data-notice-status="Escalated">Escalate</button>`
          : "";
        return `
          <tr>
            <td><strong>${escapeHtml(mn.notice_no)}</strong><span class="sub-cell">${escapeHtml(mn.notice_type)} &bull; ${escapeHtml(mn.issued_date)}</span></td>
            <td><strong>${escapeHtml(mn.property_code)}</strong><span class="sub-cell">Due: ${escapeHtml(mn.due_date || "-")}</span></td>
            <td><strong>${escapeHtml(mn.subject)}</strong><span class="sub-cell">${escapeHtml(mn.notice_body)}</span>${mn.taxpayer_reply ? `<span class="sub-cell"><strong>Reply:</strong> ${escapeHtml(mn.taxpayer_reply)}</span>` : ""}</td>
            <td>${formatINR(mn.differential_amount || 0)}</td>
            <td><span class="badge ${bCls}">${escapeHtml(mn.status)}</span></td>
            <td>
              <div class="action-group">
                ${canReply ? `<button type="button" class="btn btn-sm btn-outline" data-reply-notice="${escapeHtml(mn.notice_no)}">Reply</button>` : ""}
                ${officerBtns}
              </div>
            </td>
          </tr>`;
      }).join("")
    : `<tr><td colspan="6" class="empty-state">No statutory notices issued for your records.</td></tr>`;
}

function getDefaultSystemMasters() {
  return [
    { master_type: "assessment_year", master_code: "AY-2026-27", master_label: "2026-27", config_json: '{"isDefault":true}', is_active: 1 },
    { master_type: "assessment_year", master_code: "AY-2025-26", master_label: "2025-26", config_json: '{"isDefault":false}', is_active: 1 },
    { master_type: "property_category", master_code: "Residential", master_label: "Residential", config_json: '{"defaultTaxPct":20}', is_active: 1 },
    { master_type: "property_category", master_code: "Commercial", master_label: "Commercial", config_json: '{"defaultTaxPct":25}', is_active: 1 },
    { master_type: "exemption_category", master_code: "Senior Citizen (5%)", master_label: "Senior Citizen (5%)", config_json: '{"discountPct":5}', is_active: 1 },
  ];
}

function appendLocalPaymentAttempt(propCode, txnRef, gatewayMode, method, amount, status, reason) {
  const list = loadJsonStorage(STORAGE_KEYS.PAY_ATTEMPTS, () => []);
  list.unshift({
    property_code: propCode,
    transaction_ref: txnRef || "-",
    gateway_mode: gatewayMode,
    payment_method: method,
    attempt_amount: Math.round(Number(amount || 0)),
    status,
    failure_reason: reason,
    attempted_by: currentUser ? currentUser.username : "system",
    attempted_at: new Date().toISOString().slice(0, 19).replace("T", " "),
  });
  saveJsonStorage(STORAGE_KEYS.PAY_ATTEMPTS, list.slice(0, 100));
}

function renderCashierSection() {
  const card = document.getElementById("cashierSummaryCard");
  if (!card) return;
  const visible = hasRole(["super_admin", "municipal_officer", "cashier"]);
  card.classList.toggle("hidden", !visible);
  if (!visible) return;

  const s = cashierSummary || { todayCount: 0, todayTotal: 0, pendingReconciliations: 0, failedOrBlockedAttempts: 0 };
  const badgeEl = document.getElementById("cashierTodayTotalBadge");
  if (badgeEl) badgeEl.textContent = `Today: ${formatINR(s.todayTotal)} (${s.todayCount} txns)`;
  const metEl = document.getElementById("cashierSummaryMetrics");
  if (metEl) {
    metEl.innerHTML = `
      <div class="stat-card" style="padding:12px;"><span class="stat-label">${escapeHtml(t("todayCollectionLbl"))}</span><strong class="stat-value">${formatINR(s.todayTotal)}</strong></div>
      <div class="stat-card" style="padding:12px;"><span class="stat-label">${escapeHtml(t("pendingReconLbl"))}</span><strong class="stat-value">${s.pendingReconciliations || 0}</strong></div>
      <div class="stat-card" style="padding:12px;"><span class="stat-label">${escapeHtml(t("blockedAttemptsLbl"))}</span><strong class="stat-value">${s.failedOrBlockedAttempts || 0}</strong></div>
    `;
  }
  const tbody = document.getElementById("paymentAttemptsBody");
  if (!tbody) return;
  tbody.innerHTML = paymentAttempts.length
    ? paymentAttempts.slice(0, 25).map((a) => {
        const cls = a.status === "Verified" ? "badge-paid" : a.status === "Duplicate Blocked" ? "badge-overdue" : "badge-pending";
        return `
          <tr>
            <td><strong>${escapeHtml(a.property_code)}</strong><span class="sub-cell">${escapeHtml(a.attempted_by || "-")}</span></td>
            <td>${escapeHtml(a.gateway_mode || "sandbox")} &bull; ${escapeHtml(a.payment_method || "-")}</td>
            <td>${formatINR(a.attempt_amount || 0)}</td>
            <td><span class="badge ${cls}">${escapeHtml(a.status)}</span></td>
            <td>${escapeHtml(a.failure_reason || "-")}</td>
            <td>${escapeHtml(a.attempted_at || "-")}</td>
          </tr>`;
      }).join("")
    : `<tr><td colspan="6" class="empty-state">No payment attempt telemetry recorded yet.</td></tr>`;
}

function renderDefaultersSection() {
  const card = document.getElementById("defaultersCard");
  if (!card) return;
  const visible = hasRole(["super_admin", "municipal_officer", "tax_inspector", "cashier"]);
  card.classList.toggle("hidden", !visible);
  if (!visible) return;
  const tbody = document.getElementById("defaultersTableBody");
  if (!tbody) return;
  const isOfficer = hasRole(["super_admin", "municipal_officer"]);
  const isInspector = hasRole(["tax_inspector", "municipal_officer", "super_admin"]);
  tbody.innerHTML = defaultersList.length
    ? defaultersList.slice(0, 30).map((d) => {
        const days = Number(d.days_overdue || 0);
        const agingBadge = days > 0 ? `<span class="badge badge-overdue">${days} days overdue</span>` : `<span class="badge badge-pending">Upcoming Due</span>`;
        return `
          <tr>
            <td><strong>${escapeHtml(d.property_code)}</strong><span class="sub-cell">${escapeHtml(d.owner_name)} &bull; ${escapeHtml(d.phone || "-")}</span></td>
            <td>${escapeHtml(d.ward)}<span class="sub-cell">${escapeHtml(d.ulb_name || "-")}</span></td>
            <td><strong>${formatINR(d.total_tax)}</strong><span class="sub-cell">Penalty: ${formatINR(d.penalty_amount || 0)}</span></td>
            <td>${escapeHtml(d.due_date || "-")}<br/>${agingBadge}</td>
            <td><span class="badge ${d.status === "Overdue" ? "badge-overdue" : "badge-pending"}">${escapeHtml(d.status)}</span></td>
            <td>
              <div class="action-group">
                ${isOfficer ? `<button type="button" class="btn btn-sm btn-outline" data-issue-notice-prop="${escapeHtml(d.property_code)}">Notice</button>` : ""}
                ${isInspector ? `<button type="button" class="btn btn-sm btn-outline" data-inspect-id="${escapeHtml(d.property_code)}">Inspect</button>` : ""}
              </div>
            </td>
          </tr>`;
      }).join("")
    : `<tr><td colspan="6" class="empty-state">Zero unpaid or overdue properties in active scope.</td></tr>`;
}

function renderAdminGovernancePanels() {
  const pubBody = document.getElementById("adminNoticesBody");
  if (pubBody) {
    const list = publicNotices && publicNotices.length ? publicNotices : loadJsonStorage(STORAGE_KEYS.PUBLIC_NOTICES, getDefaultPublicNotices);
    pubBody.innerHTML = list.length
      ? list.map((n) => `
          <tr>
            <td><strong>${escapeHtml(n.notice_code)}</strong><span class="sub-cell">${escapeHtml(n.publication_date || "-")}</span></td>
            <td><strong>${escapeHtml(n.title)}</strong><span class="sub-cell">${escapeHtml(n.category)} &bull; ${escapeHtml(n.ref_no || "-")}</span></td>
            <td><span class="badge ${n.verification_status === "OFFICIAL_VERIFIED" ? "badge-paid" : "badge-pending"}">${escapeHtml(n.verification_status === "OFFICIAL_VERIFIED" ? "Official Ref" : "Demo Notice")}</span></td>
            <td>${Number(n.is_active ?? 1) ? "Active" : "Inactive"}</td>
          </tr>`).join("")
      : `<tr><td colspan="4" class="empty-state">No public notices configured.</td></tr>`;
  }

  const hBody = document.getElementById("adminHelpdeskBody");
  if (hBody) {
    hBody.innerHTML = helpdeskTickets.length
      ? helpdeskTickets.map((tk) => {
          const cls = tk.status === "Resolved" || tk.status === "Closed" ? "badge-paid" : "badge-pending";
          return `
            <tr>
              <td><strong>${escapeHtml(tk.ticket_no)}</strong><span class="sub-cell">${escapeHtml(tk.category || "General")}</span></td>
              <td><strong>${escapeHtml(tk.requester_name)}</strong><span class="sub-cell">${escapeHtml(tk.requester_email || "-")}</span></td>
              <td><strong>${escapeHtml(tk.subject)}</strong><span class="sub-cell">${escapeHtml(tk.description)}</span>${tk.staff_response ? `<span class="sub-cell"><strong>Reply:</strong> ${escapeHtml(tk.staff_response)}</span>` : ""}</td>
              <td><span class="badge ${cls}">${escapeHtml(tk.status)}</span></td>
              <td><button type="button" class="btn btn-sm btn-primary" data-reply-ticket="${escapeHtml(tk.ticket_no)}">Respond</button></td>
            </tr>`;
        }).join("")
      : `<tr><td colspan="5" class="empty-state">No helpdesk tickets found.</td></tr>`;
  }

  const mBody = document.getElementById("systemMastersBody");
  if (mBody) {
    mBody.innerHTML = systemMasters.length
      ? systemMasters.map((m) => `
          <tr>
            <td><code>${escapeHtml(m.master_type)}</code></td>
            <td><strong>${escapeHtml(m.master_code)}</strong><span class="sub-cell">${escapeHtml(m.master_label)}</span></td>
            <td><small>${escapeHtml(m.config_json || "{}")}</small></td>
            <td>${Number(m.is_active ?? 1) ? "Active" : "Disabled"}</td>
          </tr>`).join("")
      : `<tr><td colspan="4" class="empty-state">No system masters configured.</td></tr>`;
  }
}

async function handleVerifyDocument(docId, status) {
  if (!useMysqlBackend) {
    showToast("Document verification updates MySQL records when connected to XAMPP.", "info");
    return;
  }
  try {
    await callApi("verify_document", { docId, status });
    await loadPortalData();
    if (activeDossierPropertyId) openPropertyDossier(activeDossierPropertyId);
    showToast(`Document marked ${status}.`, "success");
  } catch (err) {
    showToast(err.message, "error");
  }
}

function openIssueNoticeModal(prefillPropId = "") {
  document.getElementById("issueNoticeForm").reset();
  if (prefillPropId) document.getElementById("issueNoticePropId").value = prefillPropId;
  document.getElementById("issueNoticeDiffAmt").value = "0";
  document.getElementById("issueNoticeModal").classList.remove("hidden");
}

async function handleIssueNoticeSubmit(event) {
  event.preventDefault();
  const payload = {
    propertyId: document.getElementById("issueNoticePropId").value.trim(),
    noticeType: document.getElementById("issueNoticeType").value,
    subject: document.getElementById("issueNoticeSubject").value.trim(),
    noticeBody: document.getElementById("issueNoticeBody").value.trim(),
    differentialAmount: Number(document.getElementById("issueNoticeDiffAmt").value || 0),
    dueDate: document.getElementById("issueNoticeDueDate").value || new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10),
    applyRevisedDemand: document.getElementById("issueNoticeApplyRevision").checked,
  };
  if (useMysqlBackend) {
    try {
      const res = await callApi("issue_municipal_notice", payload);
      document.getElementById("issueNoticeModal").classList.add("hidden");
      await loadPortalData();
      showToast(`Notice ${res.noticeNo} issued & taxpayer notified.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }
  const noticeNo = `MNT-2026-${Math.floor(1000 + Math.random() * 9000)}`;
  const list = loadJsonStorage(STORAGE_KEYS.M_NOTICES, getDefaultMunicipalNotices);
  list.unshift({
    notice_no: noticeNo, property_code: payload.propertyId, notice_type: payload.noticeType,
    subject: payload.subject, notice_body: payload.noticeBody, differential_amount: payload.differentialAmount,
    issued_by: currentUser.username, issued_date: new Date().toISOString().slice(0, 10),
    due_date: payload.dueDate, status: "Issued",
  });
  saveJsonStorage(STORAGE_KEYS.M_NOTICES, list);
  appendLocalAudit("ISSUE_MUNICIPAL_NOTICE", "notice", noticeNo, `Issued ${payload.noticeType} on ${payload.propertyId}`);
  document.getElementById("issueNoticeModal").classList.add("hidden");
  await loadPortalData();
  showToast(`Notice ${noticeNo} issued.`, "success");
}

async function handleResolveMunicipalNotice(noticeNo, status) {
  if (useMysqlBackend) {
    try {
      await callApi("resolve_municipal_notice", { noticeNo, status });
      await loadPortalData();
      showToast(`Notice ${noticeNo} updated to ${status}.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }
  const list = loadJsonStorage(STORAGE_KEYS.M_NOTICES, getDefaultMunicipalNotices);
  const idx = list.findIndex((n) => n.notice_no === noticeNo);
  if (idx !== -1) {
    list[idx].status = status;
    saveJsonStorage(STORAGE_KEYS.M_NOTICES, list);
    await loadPortalData();
    showToast(`Notice ${noticeNo} marked ${status}.`, "success");
  }
}

async function handlePublishPublicNotice(event) {
  event.preventDefault();
  const payload = {
    category: document.getElementById("adminNoticeCat").value,
    verificationStatus: document.getElementById("adminNoticeVer").value,
    title: document.getElementById("adminNoticeTitle").value.trim(),
    refNo: document.getElementById("adminNoticeRef").value.trim(),
    issuingAuthority: document.getElementById("adminNoticeAuth").value.trim(),
    summaryText: document.getElementById("adminNoticeSummary").value.trim(),
    publicationDate: new Date().toISOString().slice(0, 10),
  };
  if (useMysqlBackend) {
    try {
      const res = await callApi("save_public_notice", payload);
      document.getElementById("pubNoticeAdminForm").reset();
      await loadPublicPortalData();
      await loadPortalData();
      showToast(`Public notice ${res.noticeCode} published.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }
  const list = loadJsonStorage(STORAGE_KEYS.PUBLIC_NOTICES, getDefaultPublicNotices);
  const code = `NTC-2026-${Math.floor(100 + Math.random() * 899)}`;
  list.unshift({
    notice_code: code, jurisdiction_id: null, category: payload.category, title: payload.title,
    ref_no: payload.refNo, issuing_authority: payload.issuingAuthority, summary_text: payload.summaryText,
    publication_date: payload.publicationDate, effective_date: payload.publicationDate,
    verification_status: payload.verificationStatus, is_active: 1,
  });
  saveJsonStorage(STORAGE_KEYS.PUBLIC_NOTICES, list);
  publicNotices = list;
  document.getElementById("pubNoticeAdminForm").reset();
  renderAdminGovernancePanels();
  showToast(`Public notice ${code} published.`, "success");
}

function openHelpdeskReplyModal(ticketNo) {
  const tk = helpdeskTickets.find((x) => x.ticket_no === ticketNo);
  if (!tk) return;
  document.getElementById("replyTicketNo").value = tk.ticket_no;
  document.getElementById("replyTicketStatus").value = tk.status === "Open" ? "Resolved" : tk.status;
  document.getElementById("replyTicketResponse").value = tk.staff_response || "";
  document.getElementById("replyTicketSummary").innerHTML = `<strong>${escapeHtml(tk.ticket_no)}</strong> — ${escapeHtml(tk.subject)}<br/><span class="muted">${escapeHtml(tk.requester_name)} (${escapeHtml(tk.requester_email)})</span>`;
  document.getElementById("helpdeskReplyModal").classList.remove("hidden");
}

async function handleHelpdeskReplySubmit(event) {
  event.preventDefault();
  const payload = {
    ticketNo: document.getElementById("replyTicketNo").value,
    status: document.getElementById("replyTicketStatus").value,
    staffResponse: document.getElementById("replyTicketResponse").value.trim(),
  };
  if (useMysqlBackend) {
    try {
      await callApi("update_helpdesk_ticket", payload);
      document.getElementById("helpdeskReplyModal").classList.add("hidden");
      await loadPortalData();
      showToast(`Helpdesk ticket ${payload.ticketNo} updated.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }
  const list = loadJsonStorage(STORAGE_KEYS.HELPDESK, getDefaultHelpdeskTickets);
  const idx = list.findIndex((x) => x.ticket_no === payload.ticketNo);
  if (idx !== -1) {
    list[idx].status = payload.status;
    list[idx].staff_response = payload.staffResponse;
    list[idx].handled_by = currentUser.username;
    saveJsonStorage(STORAGE_KEYS.HELPDESK, list);
  }
  document.getElementById("helpdeskReplyModal").classList.add("hidden");
  await loadPortalData();
  showToast(`Helpdesk ticket ${payload.ticketNo} updated.`, "success");
}

async function handleSaveSystemMaster(event) {
  event.preventDefault();
  const payload = {
    masterType: document.getElementById("masterTypeSelect").value,
    masterCode: document.getElementById("masterCodeInput").value.trim(),
    masterLabel: document.getElementById("masterLabelInput").value.trim(),
    configJson: document.getElementById("masterConfigInput").value.trim() || "{}",
  };
  if (useMysqlBackend) {
    try {
      await callApi("save_system_master", payload);
      document.getElementById("systemMastersForm").reset();
      await loadPortalData();
      showToast("System master saved to MySQL.", "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }
  const list = loadJsonStorage(STORAGE_KEYS.MASTERS, getDefaultSystemMasters);
  const idx = list.findIndex((m) => m.master_type === payload.masterType && m.master_code === payload.masterCode);
  const rec = { master_type: payload.masterType, master_code: payload.masterCode, master_label: payload.masterLabel, config_json: payload.configJson, is_active: 1 };
  if (idx !== -1) list[idx] = rec; else list.push(rec);
  saveJsonStorage(STORAGE_KEYS.MASTERS, list);
  document.getElementById("systemMastersForm").reset();
  await loadPortalData();
  showToast("System master saved.", "success");
}

function openNoticeReplyModal(noticeNo) {
  const mn = municipalNotices.find((n) => n.notice_no === noticeNo);
  if (!mn) return;
  document.getElementById("replyNoticeNo").value = mn.notice_no;
  document.getElementById("replyNoticeText").value = mn.taxpayer_reply || "";
  document.getElementById("replyNoticeSummary").innerHTML = `
    <strong>${escapeHtml(mn.notice_no)}</strong> (${escapeHtml(mn.notice_type)}) &bull; Property: <strong>${escapeHtml(mn.property_code)}</strong><br/>
    ${escapeHtml(mn.subject)}
  `;
  document.getElementById("noticeReplyModal").classList.remove("hidden");
}

async function handleNoticeReplySubmit(event) {
  event.preventDefault();
  const noticeNo = document.getElementById("replyNoticeNo").value;
  const taxpayerReply = document.getElementById("replyNoticeText").value.trim();

  if (useMysqlBackend) {
    try {
      await callApi("reply_municipal_notice", { noticeNo, taxpayerReply });
      document.getElementById("noticeReplyModal").classList.add("hidden");
      await loadPortalData();
      showToast(`Response submitted for notice ${noticeNo}.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }
  const list = loadJsonStorage(STORAGE_KEYS.M_NOTICES, getDefaultMunicipalNotices);
  const idx = list.findIndex((n) => n.notice_no === noticeNo);
  if (idx !== -1) {
    list[idx].taxpayer_reply = taxpayerReply;
    list[idx].status = "Taxpayer Replied";
    saveJsonStorage(STORAGE_KEYS.M_NOTICES, list);
  }
  document.getElementById("noticeReplyModal").classList.add("hidden");
  await loadPortalData();
  showToast(`Response submitted for notice ${noticeNo}.`, "success");
}

async function handleGrievanceReviewSubmit(event) {
  event.preventDefault();
  const appNo = document.getElementById("reviewAppNo").value;
  const status = document.getElementById("reviewStatusSelect").value;
  const officerRemarks = document.getElementById("reviewRemarksInput").value.trim();

  if (useMysqlBackend) {
    try {
      await callApi("update_grievance", { applicationNo: appNo, status, officerRemarks });
      document.getElementById("grievanceReviewModal").classList.add("hidden");
      await loadPortalData();
      showToast(`Application ${appNo} updated.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const allProps = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
  const targetProp = allProps.find((p) => p.id.toUpperCase() === payload.propertyCode);
  if (!targetProp) {
    showToast("Property ID not found in municipal records.", "error");
    return;
  }
  if (hasRole(["citizen"]) && !properties.some((p) => p.id.toUpperCase() === payload.propertyCode)) {
    showToast("You can only submit grievances or appeals for your own properties.", "error");
    return;
  }

  const all = loadJsonStorage(STORAGE_KEYS.GRIEVANCES, createInitialGrievances);
  const idx = all.findIndex((g) => g.application_no === appNo);
  if (idx !== -1) {
    all[idx].status = status;
    all[idx].officer_remarks = officerRemarks;
    saveJsonStorage(STORAGE_KEYS.GRIEVANCES, all);
    addLocalNotification(null, "citizen", all[idx].property_code, "Application Update", `Application ${appNo} updated to ${status}: ${officerRemarks}`);
    appendLocalAudit("UPDATE_GRIEVANCE", "grievance", appNo, `Marked ${appNo} as ${status}`);
  }
  document.getElementById("grievanceReviewModal").classList.add("hidden");
  await loadPortalData();
  showToast(`Application ${appNo} updated to ${status}.`, "success");
}

// ==========================================================================
// 11. REPORTS, AUDIT LOGS, ADMIN USERS & BACKUP/RESTORE
// ==========================================================================
const REPORT_PERMISSIONS = {
  jurisdictions_summary: ["super_admin", "municipal_officer", "cashier"],
  methodology: ["super_admin", "municipal_officer"],
  ward: ["super_admin", "municipal_officer", "tax_inspector", "cashier"],
  monthly: ["super_admin", "municipal_officer", "cashier"],
  pending: ["super_admin", "municipal_officer", "tax_inspector", "cashier"],
  registrations: ["super_admin", "municipal_officer", "tax_inspector"],
  category: ["super_admin", "municipal_officer", "cashier"],
  assessments: ["super_admin", "municipal_officer", "tax_inspector"],
  officer_activity: ["super_admin", "municipal_officer"],
  reconciliation: ["super_admin", "municipal_officer", "cashier"],
  grievances: ["super_admin", "municipal_officer", "tax_inspector"],
};

const REPORT_TITLE_KEYS = {
  jurisdictions_summary: "repJurisdictions",
  methodology: "repMethodology",
  ward: "repWard",
  monthly: "repMonthly",
  pending: "repPending",
  registrations: "repRegistrations",
  category: "repCategory",
  assessments: "repAssessments",
  officer_activity: "repOfficerActivity",
  reconciliation: "repReconciliation",
  grievances: "repGrievances",
};

function buildOfflineReport(type, filters = {}) {
  let headers = [];
  let rows = [];
  const fProps = properties.filter((p) => {
    if (filters.jurisdictionId && String(p.jurisdictionId || 1) !== String(filters.jurisdictionId)) return false;
    if (filters.assessmentYear && String(p.assessmentYear || "") !== String(filters.assessmentYear)) return false;
    const m = String(p.assessmentMethod || (p.tax && p.tax.assessmentMethod) || "UAV").toUpperCase();
    if (filters.method && m !== String(filters.method).toUpperCase()) return false;
    return true;
  });

  if (type === "jurisdictions_summary") {
    headers = ["State", "Municipality / ULB", "Code", "Method", "Properties", "Assessed (INR)", "Collected (INR)", "Efficiency (%)"];
    const jList = (jurisdictions && jurisdictions.length) ? jurisdictions : getDefaultJurisdictions();
    const map = {};
    jList.forEach((j) => {
      if (filters.jurisdictionId && String(j.id) !== String(filters.jurisdictionId)) return;
      map[j.id] = { state: j.state_name, ulb: j.ulb_name, code: j.jurisdiction_code, method: (j.activeRule && j.activeRule.assessment_method) || "UAV", cnt: 0, assessed: 0, collected: 0 };
    });
    fProps.forEach((p) => {
      const jid = p.jurisdictionId || 1;
      if (!map[jid]) map[jid] = { state: "Pan-India", ulb: p.jurisdictionName || "ULB", code: "ULB", method: p.assessmentMethod || "UAV", cnt: 0, assessed: 0, collected: 0 };
      map[jid].cnt++;
      map[jid].assessed += Number(p.tax.totalTax || 0);
      if (p.status === "Paid") map[jid].collected += Number(p.tax.totalTax || 0);
    });
    rows = Object.values(map).map((d) => {
      const eff = d.assessed > 0 ? ((d.collected / d.assessed) * 100).toFixed(1) : "0.0";
      return [d.state, d.ulb, d.code, d.method, d.cnt, d.assessed, d.collected, `${eff}%`];
    });
  } else if (type === "methodology") {
    headers = ["Assessment Method", "Properties Assessed", "Total Demand (INR)", "Total Collected (INR)", "Pending (INR)"];
    const mMap = {};
    fProps.forEach((p) => {
      const m = String(p.assessmentMethod || (p.tax && p.tax.assessmentMethod) || "UAV").toUpperCase();
      if (!mMap[m]) mMap[m] = { count: 0, assessed: 0, collected: 0 };
      mMap[m].count++;
      mMap[m].assessed += Number(p.tax.totalTax || 0);
      if (p.status === "Paid") mMap[m].collected += Number(p.tax.totalTax || 0);
    });
    rows = Object.entries(mMap).map(([m, d]) => [m, d.count, d.assessed, d.collected, d.assessed - d.collected]);
  } else if (type === "ward") {
    headers = ["Ward", "Properties", "Assessed (INR)", "Collected (INR)", "Pending (INR)"];
    const map = {};
    fProps.forEach((p) => {
      if (!map[p.ward]) map[p.ward] = { count: 0, assessed: 0, collected: 0 };
      map[p.ward].count++;
      map[p.ward].assessed += p.tax.totalTax;
      if (p.status === "Paid") map[p.ward].collected += p.tax.totalTax;
    });
    rows = Object.entries(map).map(([w, d]) => [w, d.count, d.assessed, d.collected, d.assessed - d.collected]);
  } else if (type === "monthly") {
    headers = ["Month", "Receipts Count", "Total Collected (INR)"];
    const mMap = {};
    fProps.filter((p) => p.status === "Paid").forEach((p) => {
      const m = p.paymentDateIso ? p.paymentDateIso.slice(0, 7) : "2026-04";
      if (!mMap[m]) mMap[m] = { count: 0, total: 0 };
      mMap[m].count++;
      mMap[m].total += p.tax.totalTax;
    });
    rows = Object.entries(mMap).map(([m, d]) => [m, d.count, d.total]);
  } else if (type === "pending") {
    headers = ["Property ID", "Owner", "Ward", "Due Date", "Status", "Total Due (INR)"];
    rows = fProps.filter((p) => p.status !== "Paid").map((p) => [p.id, p.ownerName, p.ward, p.dueDate || "-", p.status, p.tax.totalTax]);
  } else if (type === "registrations") {
    headers = ["Property ID", "Registered Date", "Owner", "Ward", "Category", "Area (sq.ft)", "Record Status"];
    rows = fProps.map((p) => [p.id, p.registeredAt || "-", p.ownerName, p.ward, p.propertyType, p.areaSqFt, p.propertyStatus || "Active"]);
  } else if (type === "category") {
    headers = ["Property Category", "Units", "Total Assessed (INR)", "Collected (INR)", "Pending (INR)"];
    const cMap = {};
    fProps.forEach((p) => {
      if (!cMap[p.propertyType]) cMap[p.propertyType] = { count: 0, assessed: 0, collected: 0 };
      cMap[p.propertyType].count++;
      cMap[p.propertyType].assessed += p.tax.totalTax;
      if (p.status === "Paid") cMap[p.propertyType].collected += p.tax.totalTax;
    });
    rows = Object.entries(cMap).map(([c, d]) => [c, d.count, d.assessed, d.collected, d.assessed - d.collected]);
  } else if (type === "assessments") {
    headers = ["Property ID", "Assessment Year", "Owner", "Ward", "Category", "Rebate (INR)", "Penalty (INR)", "Assessed Amount (INR)", "Assessed By", "Assessed At"];
    fProps.forEach((p) => {
      const hist = (p.assessmentHistory && p.assessmentHistory.length) ? p.assessmentHistory : [{
        assessment_year: p.assessmentYear,
        rebate_amount: (p.tax.rebate || 0) + (p.tax.exemptionDiscount || 0),
        penalty_amount: p.tax.penalty || 0,
        assessed_amount: p.tax.totalTax,
        assessed_by: "system",
        assessed_at: p.registeredAt || "-",
      }];
      hist.forEach((a) => {
        rows.push([p.id, a.assessment_year, p.ownerName, p.ward, p.propertyType, a.rebate_amount, a.penalty_amount, a.assessed_amount, a.assessed_by, a.assessed_at]);
      });
    });
  } else if (type === "officer_activity") {
    headers = ["Timestamp", "Actor", "Role", "Action", "Entity", "Summary"];
    rows = auditLogs
      .filter((l) => ["super_admin", "municipal_officer", "tax_inspector", "cashier"].includes(l.actor_role))
      .map((l) => [l.created_at || "-", l.actor_username, ROLE_LABELS[l.actor_role] || l.actor_role, l.action_type, `${l.entity_type} #${l.entity_id}`, l.summary]);
  } else if (type === "reconciliation") {
    headers = ["Receipt No", "Transaction ID", "Property ID", "Amount (INR)", "Method", "Recon Status", "Reconciled By", "Date"];
    rows = fProps
      .filter((p) => p.status === "Paid")
      .map((p) => [p.receiptNo || "-", p.transactionId || "-", p.id, p.tax.totalTax, p.paymentMethod || "-", p.reconciliationStatus || "Pending", p.reconciledBy || "-", p.paymentDate || "-"]);
  } else if (type === "grievances") {
    headers = ["Application No", "Property ID", "Request Type", "Applicant", "Subject", "Status", "Officer Remarks", "Submitted At"];
    rows = grievances.map((g) => [g.application_no, g.property_code, g.request_type, g.applicant_name || "-", g.subject, g.status, g.officer_remarks || "-", g.created_at || "-"]);
  }
  return { headers, rows };
}

async function renderSelectedReport(useCached = false) {
  const sel = document.getElementById("reportTypeSelect");
  if (!sel) return;
  Array.from(sel.options).forEach((opt) => {
    const allowed = REPORT_PERMISSIONS[opt.value] || [];
    opt.disabled = currentUser ? !allowed.includes(currentUser.role) : false;
  });
  if (sel.selectedOptions[0] && sel.selectedOptions[0].disabled) {
    const firstAllowed = Array.from(sel.options).find((o) => !o.disabled);
    if (firstAllowed) sel.value = firstAllowed.value;
  }

  const type = sel.value;
  const title = t(REPORT_TITLE_KEYS[type] || "repWard");
  const filterJurId = document.getElementById("reportJurisdictionFilter")?.value || "";
  const filterYear = document.getElementById("reportYearFilter")?.value || "";
  const filterMethod = document.getElementById("reportMethodFilter")?.value || "";

  if (!useCached) {
    if (useMysqlBackend && currentUser && hasRole(REPORT_PERMISSIONS[type] || [])) {
      try {
        const res = await callApi("get_report", null, {
          type,
          jurisdictionId: filterJurId,
          assessmentYear: filterYear,
          method: filterMethod,
        });
        currentReportRows = { title, headers: res.headers || [], rows: res.rows || [] };
      } catch (err) {
        currentReportRows = { title, headers: ["Access / Error"], rows: [[err.message]] };
      }
    } else {
      const built = buildOfflineReport(type, { jurisdictionId: filterJurId, assessmentYear: filterYear, method: filterMethod });
      currentReportRows = { title, headers: built.headers, rows: built.rows };
    }
  } else {
    currentReportRows.title = title;
  }

  const q = (document.getElementById("reportSearchInput")?.value || "").trim().toLowerCase();
  const filteredRows = q
    ? currentReportRows.rows.filter((r) => r.some((cell) => String(cell ?? "").toLowerCase().includes(q)))
    : currentReportRows.rows;

  const rState = TABLE_STATE.reports;
  const sortedRows = rState.sortKey !== null
    ? sortByKey(filteredRows, Number(rState.sortKey), rState.sortDir, (row, idx) => row[idx])
    : filteredRows;
  const pgRep = paginateRows(sortedRows, rState);
  renderPaginationBar("reportPaginationBar", "reports", pgRep, () => renderSelectedReport(true));

  document.getElementById("reportTitleHeading").textContent = title;
  document.getElementById("reportGeneratedAt").textContent = `Generated: ${new Date().toLocaleString("en-IN")}`;
  document.getElementById("reportTable").innerHTML = `
    <thead>
      <tr>
        ${currentReportRows.headers.map((h, i) => `
          <th class="sortable-th" data-sort-table="reports" data-sort-key="${i}">
            ${escapeHtml(h)} <span class="sort-ind">${String(rState.sortKey) === String(i) ? (rState.sortDir === "asc" ? "▲" : "▼") : ""}</span>
          </th>`).join("")}
      </tr>
    </thead>
    <tbody>
      ${pgRep.slice.length
        ? pgRep.slice.map((r) => `<tr>${r.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")
        : `<tr><td colspan="${Math.max(1, currentReportRows.headers.length)}" class="empty-state">No records for this report.</td></tr>`}
    </tbody>
  `;
}

function downloadCsvFile(filename, headers, rows) {
  const lines = [headers.join(",")];
  rows.forEach((r) => lines.push(r.map((c) => `"${String(c == null ? "" : c).replace(/"/g, '""')}"`).join(",")));
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function exportPropertiesCsv() {
  const headers = ["Property ID", "Owner", "Phone", "Ward", "Zone", "Category", "Usage", "Area", "Total Tax", "Status", "Receipt No", "Txn ID"];
  const rows = properties.map((p) => [
    p.id, p.ownerName, p.phone, p.ward, p.zone, p.propertyType, p.propertyUsage, p.areaSqFt, p.tax.totalTax, p.status, p.receiptNo || "", p.transactionId || "",
  ]);
  downloadCsvFile("municipal-house-tax-records.csv", headers, rows);
  showToast("Properties CSV downloaded.", "success");
}

function printReportAsPdf() {
  const area = document.getElementById("printableReportArea").innerHTML;
  const win = window.open("", "_blank", "width=900,height=700");
  if (!win) {
    window.print();
    return;
  }
  win.document.write(`
    <!DOCTYPE html><html><head><title>${escapeHtml(currentReportRows.title)}</title>
    <style>
      body{font-family:Segoe UI,sans-serif;padding:24px;color:#0f172a}
      h2,h3{margin:0 0 8px} table{width:100%;border-collapse:collapse;margin-top:14px}
      th,td{border:1px solid #cbd5e1;padding:8px 10px;text-align:left;font-size:13px}
      th{background:#f1f5f9}
    </style></head><body>
    <h2>${escapeHtml(taxRules.municipalityName)}</h2>
    ${area}
    <script>window.onload=function(){window.print();}</script>
    </body></html>
  `);
  win.document.close();
}

function renderAuditLogsTable() {
  const aState = TABLE_STATE.audit;
  const sorted = sortByKey(auditLogs, aState.sortKey, aState.sortDir);
  updateSortIndicators("audit");
  const pgAud = paginateRows(sorted, aState);
  renderPaginationBar("auditPaginationBar", "audit", pgAud, renderAuditLogsTable);

  document.getElementById("auditLogsBody").innerHTML = pgAud.slice.length
    ? pgAud.slice.map((l) => `
        <tr>
          <td>${escapeHtml(l.created_at || "")}</td>
          <td><strong>${escapeHtml(l.actor_username)}</strong><span class="sub-cell">${escapeHtml(ROLE_LABELS[l.actor_role] || l.actor_role)}</span></td>
          <td><span class="badge badge-info">${escapeHtml(l.action_type)}</span></td>
          <td>${escapeHtml(l.entity_type)} #${escapeHtml(l.entity_id)}</td>
          <td>${escapeHtml(l.summary)}</td>
        </tr>
      `).join("")
    : `<tr><td colspan="5" class="empty-state">No audit logs recorded yet.</td></tr>`;
}

async function renderAdminUsersTable() {
  let users = [];
  if (useMysqlBackend) {
    try {
      const res = await callApi("list_users");
      users = res.users || [];
    } catch {
      users = [];
    }
  } else {
    users = getLocalUsers();
  }

  const tbody = document.getElementById("usersAdminTableBody");
  if (!tbody) return;
  const isSuper = hasRole(["super_admin"]);

  tbody.innerHTML = users.map((u) => `
    <tr>
      <td><strong>${escapeHtml(u.username)}</strong><span class="sub-cell">${escapeHtml(u.full_name || u.fullName)}</span></td>
      <td>${escapeHtml(u.email || "-")}</td>
      <td>
        <select data-user-role="${u.id}" ${isSuper ? "" : "disabled"}>
          ${Object.entries(ROLE_LABELS).map(([k, label]) => `<option value="${k}" ${u.role === k ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
        </select>
      </td>
      <td>
        <input type="checkbox" data-user-active="${u.id}" ${(u.is_active === undefined ? u.isActive !== false : Boolean(Number(u.is_active))) ? "checked" : ""} ${isSuper ? "" : "disabled"} />
      </td>
      <td>${isSuper ? `<button type="button" class="btn btn-sm btn-primary" data-save-user="${u.id}">Update</button>` : "-"}</td>
    </tr>
  `).join("");
}

async function handleAdminUserSave(userId) {
  const role = document.querySelector(`select[data-user-role="${userId}"]`).value;
  const isActive = document.querySelector(`input[data-user-active="${userId}"]`).checked;

  if (useMysqlBackend) {
    try {
      await callApi("update_user_role", { userId, role, isActive });
      await loadPortalData();
      showToast("User role updated in MySQL.", "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const users = getLocalUsers();
  const idx = users.findIndex((u) => String(u.id) === String(userId));
  if (idx !== -1) {
    users[idx].role = role;
    users[idx].isActive = isActive;
    saveJsonStorage(STORAGE_KEYS.USERS, users);
    appendLocalAudit("UPDATE_USER_ROLE", "user", users[idx].username, `Updated role to ${role}`);
    await loadPortalData();
    showToast("User role updated.", "success");
  }
}

async function renderAdminWardsTable() {
  let users = [];
  if (useMysqlBackend) {
    try {
      const res = await callApi("list_users");
      users = res.users || [];
    } catch {
      users = [];
    }
  } else {
    users = getLocalUsers();
  }

  const inspectors = users.filter((u) => u.role === "tax_inspector" && (u.is_active === undefined ? u.isActive !== false : Boolean(Number(u.is_active))));
  const tbody = document.getElementById("wardsAdminTableBody");
  if (!tbody) return;
  const canAssign = hasRole(["super_admin", "municipal_officer"]);

  tbody.innerHTML = wards.map((w) => `
    <tr>
      <td><strong>${escapeHtml(w.ward_code)}</strong> &bull; ${escapeHtml(w.ward_name)}</td>
      <td>${escapeHtml(w.zone)}</td>
      <td><input type="number" step="0.05" min="0.5" max="3" value="${Number(w.ward_multiplier || 1).toFixed(2)}" data-ward-mult="${w.id}" ${canAssign ? "" : "disabled"} style="width:90px;" /></td>
      <td>
        <select data-ward-inspector="${w.id}" ${canAssign ? "" : "disabled"}>
          <option value="">Unassigned</option>
          ${inspectors.map((ins) => `<option value="${ins.id}" ${String(w.assigned_inspector_id) === String(ins.id) ? "selected" : ""}>${escapeHtml(ins.full_name || ins.fullName)} (@${escapeHtml(ins.username)})</option>`).join("")}
        </select>
      </td>
      <td>${canAssign ? `<button type="button" class="btn btn-sm btn-primary" data-save-ward="${w.id}">Save</button>` : "-"}</td>
    </tr>
  `).join("");
}

async function handleWardSave(wardId) {
  const wardMultiplier = Number(document.querySelector(`input[data-ward-mult="${wardId}"]`).value || 1);
  const inspectorVal = document.querySelector(`select[data-ward-inspector="${wardId}"]`).value;
  const inspectorId = inspectorVal ? Number(inspectorVal) : null;

  if (useMysqlBackend) {
    try {
      await callApi("assign_inspector_ward", { wardId, inspectorId, wardMultiplier });
      await loadPortalData();
      showToast("Ward assignment & multiplier updated in MySQL.", "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const allWards = loadJsonStorage(STORAGE_KEYS.WARDS, getDefaultWards);
  const idx = allWards.findIndex((w) => String(w.id) === String(wardId));
  if (idx !== -1) {
    allWards[idx].ward_multiplier = wardMultiplier;
    allWards[idx].assigned_inspector_id = inspectorId;
    saveJsonStorage(STORAGE_KEYS.WARDS, allWards);
    appendLocalAudit("ASSIGN_WARD_INSPECTOR", "ward", String(wardId), `Updated ward #${wardId} multiplier ${wardMultiplier}`);
    await loadPortalData();
    showToast("Ward assignment saved.", "success");
  }
}

// Step 3 Workflow Handlers: Property Approval, Inspections, Reconciliation, Refunds
function openPropertyReviewModal(propertyId) {
  const prop = properties.find((p) => p.id === propertyId);
  if (!prop) return;
  document.getElementById("reviewPropId").value = prop.id;
  document.getElementById("reviewPropDecision").value = "approve";
  document.getElementById("reviewPropRemarks").value = "";
  document.getElementById("reviewPropSummary").innerHTML = `
    <strong>${escapeHtml(prop.id)}</strong> — ${escapeHtml(prop.ownerName)} (${escapeHtml(prop.ward)})<br/>
    Current Status: <strong>${escapeHtml(prop.propertyStatus || "Active")}</strong> &bull; Assessed Tax: <strong>${formatINR(prop.tax.totalTax)}</strong>
  `;
  document.getElementById("propertyReviewModal").classList.remove("hidden");
}

async function handlePropertyReviewSubmit(event) {
  event.preventDefault();
  const propertyId = document.getElementById("reviewPropId").value;
  const decision = document.getElementById("reviewPropDecision").value;
  const remarks = document.getElementById("reviewPropRemarks").value.trim();

  if (decision === "reject" && !remarks) {
    showToast("Rejection remarks are required.", "error");
    return;
  }

  if (useMysqlBackend) {
    try {
      await callApi("review_property", { propertyId, decision, remarks });
      document.getElementById("propertyReviewModal").classList.add("hidden");
      await loadPortalData();
      showToast(`Property ${propertyId} ${decision === "approve" ? "approved" : "rejected"}.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const all = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
  const idx = all.findIndex((p) => p.id === propertyId);
  if (idx !== -1) {
    const newStatus = decision === "approve" ? "Active" : "Rejected";
    all[idx].propertyStatus = newStatus;
    saveJsonStorage(STORAGE_KEYS.PROPS, all);
    addLocalNotification(all[idx].ownerUserId, "citizen", propertyId, decision === "approve" ? "Property Approved" : "Property Rejected", `Property ${propertyId} ${newStatus}: ${remarks || "Verified"}`);
    appendLocalAudit(decision === "approve" ? "APPROVE_PROPERTY" : "REJECT_PROPERTY", "property", propertyId, `Property ${propertyId} marked ${newStatus}`);
  }
  document.getElementById("propertyReviewModal").classList.add("hidden");
  await loadPortalData();
  showToast(`Property ${propertyId} updated.`, "success");
}

function openInspectionModal(propertyId) {
  const prop = properties.find((p) => p.id === propertyId);
  if (!prop) return;
  document.getElementById("inspPropId").value = prop.id;
  document.getElementById("inspStatusSelect").value = "Verified";
  document.getElementById("inspRecArea").value = "";
  document.getElementById("inspRecType").value = "";
  document.getElementById("inspRemarks").value = "";
  document.getElementById("inspectionModal").classList.remove("hidden");
}

async function handleInspectionSubmit(event) {
  event.preventDefault();
  const payload = {
    propertyId: document.getElementById("inspPropId").value,
    inspectionStatus: document.getElementById("inspStatusSelect").value,
    recommendedAreaSqFt: document.getElementById("inspRecArea").value ? Number(document.getElementById("inspRecArea").value) : null,
    recommendedType: document.getElementById("inspRecType").value,
    remarks: document.getElementById("inspRemarks").value.trim(),
  };

  if (useMysqlBackend) {
    try {
      const res = await callApi("submit_inspection", payload);
      document.getElementById("inspectionModal").classList.add("hidden");
      await loadPortalData();
      const diffTxt = res.differentialTax && Number(res.differentialTax) !== 0
        ? ` (Est. differential: ${formatINR(res.differentialTax)})`
        : "";
      showToast(`Inspection recorded for ${payload.propertyId}.${diffTxt}`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  if (currentUser.role === "tax_inspector") {
    const assigned = wards.filter((w) => String(w.assigned_inspector_id) === String(currentUser.id)).map((w) => w.ward_name);
    const propObj = properties.find((p) => p.id === payload.propertyId);
    if (assigned.length > 0 && propObj && !assigned.includes(propObj.ward)) {
      showToast("Access denied: this property is outside your assigned wards.", "error");
      return;
    }
  }

  const all = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
  const idx = all.findIndex((p) => p.id === payload.propertyId);
  if (idx !== -1) {
    all[idx].inspections = all[idx].inspections || [];
    all[idx].inspections.unshift({
      inspector_username: currentUser.username,
      inspection_status: payload.inspectionStatus,
      recommended_area_sqft: payload.recommendedAreaSqFt,
      recommended_type: payload.recommendedType,
      remarks: payload.remarks,
      inspected_at: new Date().toISOString().slice(0, 10),
    });
    saveJsonStorage(STORAGE_KEYS.PROPS, all);
    addLocalNotification(null, "municipal_officer", payload.propertyId, "Inspection Submitted", `Inspector ${currentUser.username} logged ${payload.inspectionStatus} for ${payload.propertyId}.`);
    appendLocalAudit("SUBMIT_INSPECTION", "property", payload.propertyId, `Inspection (${payload.inspectionStatus}) submitted`);
  }
  document.getElementById("inspectionModal").classList.add("hidden");
  await loadPortalData();
  showToast(`Inspection saved for ${payload.propertyId}.`, "success");
}

function openReconcileModal(receiptNo, propertyId) {
  document.getElementById("reconReceiptNo").value = receiptNo;
  document.getElementById("reconStatusSelect").value = "Reconciled";
  document.getElementById("reconRemarks").value = "Verified against municipal settlement batch";
  document.getElementById("reconSummary").innerHTML = `Receipt: <strong>${escapeHtml(receiptNo)}</strong> &bull; Property: <strong>${escapeHtml(propertyId)}</strong>`;
  document.getElementById("reconcileModal").classList.remove("hidden");
}

async function handleReconcileSubmit(event) {
  event.preventDefault();
  const receiptNo = document.getElementById("reconReceiptNo").value;
  const status = document.getElementById("reconStatusSelect").value;
  const remarks = document.getElementById("reconRemarks").value.trim();

  if (useMysqlBackend) {
    try {
      await callApi("reconcile_payment", { receiptNo, status, remarks });
      document.getElementById("reconcileModal").classList.add("hidden");
      await loadPortalData();
      showToast(`Receipt ${receiptNo} marked ${status}.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const all = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
  const idx = all.findIndex((p) => p.receiptNo === receiptNo);
  if (idx !== -1) {
    if (all[idx].reconciliationStatus === "Reconciled") {
      showToast("Duplicate reconciliation blocked: already reconciled.", "error");
      return;
    }
    all[idx].reconciliationStatus = status;
    all[idx].reconciledBy = currentUser.username;
    saveJsonStorage(STORAGE_KEYS.PROPS, all);
    if (status === "Discrepancy") {
      addLocalNotification(null, "municipal_officer", all[idx].id, "Reconciliation Discrepancy", `Discrepancy flagged on ${receiptNo}: ${remarks}`);
    }
    appendLocalAudit("RECONCILE_PAYMENT", "payment", receiptNo, `Payment ${receiptNo} marked ${status}`);
  }
  document.getElementById("reconcileModal").classList.add("hidden");
  await loadPortalData();
  showToast(`Reconciliation saved (${status}).`, "success");
}

function openRefundRequestModal(receiptNo, propertyId, amount) {
  document.getElementById("refundReqReceiptNo").value = receiptNo;
  document.getElementById("refundReqReason").value = "";
  document.getElementById("refundReqSummary").innerHTML = `Receipt: <strong>${escapeHtml(receiptNo)}</strong> &bull; Property: <strong>${escapeHtml(propertyId)}</strong> &bull; Amount: <strong>${formatINR(amount)}</strong>`;
  document.getElementById("refundRequestModal").classList.remove("hidden");
}

async function handleRefundRequestSubmit(event) {
  event.preventDefault();
  const receiptNo = document.getElementById("refundReqReceiptNo").value;
  const reason = document.getElementById("refundReqReason").value.trim();

  if (useMysqlBackend) {
    try {
      const res = await callApi("submit_refund", { receiptNo, reason });
      document.getElementById("refundRequestModal").classList.add("hidden");
      await loadPortalData();
      showToast(`Refund request ${res.refundNo} submitted.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const allRfd = loadJsonStorage(STORAGE_KEYS.REFUNDS, () => []);
  if (allRfd.some((r) => r.receipt_no === receiptNo && ["Submitted", "Under Review", "Approved", "Refunded"].includes(r.status))) {
    showToast("Duplicate refund blocked: a refund request already exists for this receipt.", "error");
    return;
  }
  const prop = properties.find((p) => p.receiptNo === receiptNo);
  const refundNo = `RFD-2026-${Math.floor(1000 + Math.random() * 9000)}`;
  allRfd.unshift({
    refund_no: refundNo,
    receipt_no: receiptNo,
    property_code: prop ? prop.id : "",
    requested_by_username: currentUser.username,
    requested_by_user_id: currentUser.id,
    amount: prop ? prop.tax.totalTax : 0,
    reason,
    status: "Submitted",
    officer_remarks: "",
    created_at: new Date().toISOString().slice(0, 10),
  });
  saveJsonStorage(STORAGE_KEYS.REFUNDS, allRfd);
  addLocalNotification(null, "municipal_officer", prop ? prop.id : "", "Refund Requested", `Refund ${refundNo} requested for ${receiptNo}.`);
  appendLocalAudit("SUBMIT_REFUND", "refund", refundNo, `Submitted refund request ${refundNo} for ${receiptNo}`);
  document.getElementById("refundRequestModal").classList.add("hidden");
  await loadPortalData();
  showToast(`Refund request ${refundNo} submitted.`, "success");
}

function toggleRefundSettlementFields() {
  const isRefunded = document.getElementById("refundRevStatus").value === "Refunded";
  document.getElementById("refundSettlementGroup").classList.toggle("hidden", !isRefunded);
  document.getElementById("refundSettlementRef").required = isRefunded;
  document.getElementById("refundSandboxOtp").required = isRefunded;
}

function openRefundReviewModal(refundNo) {
  const rf = refunds.find((r) => r.refund_no === refundNo);
  if (!rf) return;
  document.getElementById("refundRevNo").value = rf.refund_no;
  document.getElementById("refundRevStatus").value = rf.status === "Approved" ? "Refunded" : "Approved";
  document.getElementById("refundSettlementRef").value = "";
  document.getElementById("refundSandboxOtp").value = "";
  document.getElementById("refundRevRemarks").value = rf.officer_remarks || "";
  toggleRefundSettlementFields();
  document.getElementById("refundReviewModal").classList.remove("hidden");
}

async function handleRefundReviewSubmit(event) {
  event.preventDefault();
  const refundNo = document.getElementById("refundRevNo").value;
  const status = document.getElementById("refundRevStatus").value;
  const officerRemarks = document.getElementById("refundRevRemarks").value.trim();
  const settlementRef = document.getElementById("refundSettlementRef").value.trim();
  const sandboxOtp = document.getElementById("refundSandboxOtp").value.trim();

  if (status === "Refunded" && (!settlementRef || sandboxOtp !== "1234")) {
    showToast("Verified settlement reference and sandbox OTP (1234) are required.", "error");
    return;
  }

  if (useMysqlBackend) {
    try {
      await callApi("update_refund", { refundNo, status, officerRemarks, settlementRef, sandboxOtp });
      document.getElementById("refundReviewModal").classList.add("hidden");
      await loadPortalData();
      showToast(`Refund ${refundNo} updated to ${status}.`, "success");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const allRfd = loadJsonStorage(STORAGE_KEYS.REFUNDS, () => []);
  const idx = allRfd.findIndex((r) => r.refund_no === refundNo);
  if (idx !== -1) {
    const allowed = {
      Submitted: ["Under Review", "Approved", "Rejected"],
      "Under Review": ["Approved", "Rejected"],
      Approved: ["Refunded"],
    };
    const curr = allRfd[idx].status;
    if (!allowed[curr] || !allowed[curr].includes(status)) {
      showToast(`Invalid status transition from ${curr} to ${status}.`, "error");
      return;
    }
    allRfd[idx].status = status;
    allRfd[idx].officer_remarks = status === "Refunded" ? `${officerRemarks} [Verified Ref: ${settlementRef}]` : officerRemarks;
    saveJsonStorage(STORAGE_KEYS.REFUNDS, allRfd);
    addLocalNotification(allRfd[idx].requested_by_user_id, "citizen", allRfd[idx].property_code, "Refund Update", `Refund ${refundNo} updated to ${status}.`);
    appendLocalAudit("UPDATE_REFUND", "refund", refundNo, `Refund ${refundNo} moved from ${curr} to ${status}`);
  }
  document.getElementById("refundReviewModal").classList.add("hidden");
  await loadPortalData();
  showToast(`Refund ${refundNo} updated to ${status}.`, "success");
}

async function downloadFullBackup() {
  let backup;
  if (useMysqlBackend) {
    try {
      const res = await callApi("export_backup");
      backup = res.backup;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  } else {
    backup = {
      exportedAt: new Date().toISOString(),
      exportedBy: currentUser.username,
      taxRules: loadJsonStorage(STORAGE_KEYS.RULES, getDefaultTaxRules),
      properties: loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties),
      grievances: loadJsonStorage(STORAGE_KEYS.GRIEVANCES, createInitialGrievances),
      auditLogs: loadJsonStorage(STORAGE_KEYS.AUDIT, () => []),
    };
  }
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `house-tax-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast("Full database backup JSON downloaded.", "success");
}

function handleRestoreBackup(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const data = JSON.parse(reader.result);
      if (useMysqlBackend) {
        const res = await callApi("restore_backup_safe", { backup: data });
        await loadPortalData();
        showToast(`Safe MySQL config restore complete (Masters: ${res.restored.systemMasters}, Notices: ${res.restored.publicNotices}).`, "success");
        event.target.value = "";
        return;
      }
      if (data.taxRules && !Array.isArray(data.taxRules)) saveJsonStorage(STORAGE_KEYS.RULES, data.taxRules);
      if (Array.isArray(data.properties)) saveJsonStorage(STORAGE_KEYS.PROPS, data.properties);
      if (Array.isArray(data.grievances)) saveJsonStorage(STORAGE_KEYS.GRIEVANCES, data.grievances);
      if (Array.isArray(data.auditLogs)) saveJsonStorage(STORAGE_KEYS.AUDIT, data.auditLogs);
      appendLocalAudit("RESTORE_BACKUP", "database", "local", `Restored backup from ${file.name}`);
      await loadPortalData();
      showToast("Backup restored successfully.", "success");
    } catch (err) {
      showToast((err && err.message) || "Invalid backup JSON file.", "error");
    }
    event.target.value = "";
  };
  reader.readAsText(file);
}

// ==========================================================================
// 11B. INDIA-WIDE PUBLIC PORTAL (Homepage, Calculator, Lookup, Notices, Helpdesk)
// ==========================================================================
let publicStats = {
  totalProperties: 0, totalAssessed: 0, totalCollected: 0,
  pendingProperties: 0, overdueProperties: 0, collectionEfficiencyPct: 0, activeJurisdictions: 0,
};
let publicUlbSummary = [];
let publicNotices = [];
let selectedPubState = "";
let selectedPubJurId = 1;

function getDefaultPublicNotices() {
  return [
    {
      notice_code: "NTC-2026-001", jurisdiction_id: null, category: "Announcement",
      title: "FY 2026-27 Property Tax Assessment & Prototype Testing Notice (Demo Schedule)",
      ref_no: "DEMO/ULB/2026/01", issuing_authority: "Digital House Tax System — Prototype Administration",
      summary_text: "Property assessment cycle 2026-27 is open for multi-jurisdiction prototype testing across UAV, Capital Value (CV), and Annual Rental Value (ARV) configurations. Demo preset rates are non-statutory.",
      publication_date: "2026-04-01", effective_date: "2026-04-01", attachment_url: null, verification_status: "DEMO_ANNOUNCEMENT",
    },
    {
      notice_code: "NTC-2026-002", jurisdiction_id: 2, category: "Rebate",
      title: "Bengaluru BBMP Reference: 5% Early Lump-Sum Property Tax Rebate & SAS UAV Reference",
      ref_no: "BBMP-ACT-2020-SEC144-REF", issuing_authority: "Verified Public Portal Reference (bbmptax.karnataka.gov.in)",
      summary_text: "Under Section 144 of the BBMP Act, 2020 and SAS portal notifications, lump-sum annual payment within the notified early window (commonly extended up to May 31 per Government notifications) carries a 5% rebate, with 24% statutory cesses on base tax.",
      publication_date: "2026-04-05", effective_date: "2026-04-01", attachment_url: "https://bbmptax.karnataka.gov.in", verification_status: "OFFICIAL_VERIFIED",
    },
    {
      notice_code: "NTC-2026-003", jurisdiction_id: null, category: "Payment Due",
      title: "Sample Municipal Payment Schedule & Overdue Late Interest Alert (Demo Data)",
      ref_no: "DEMO/REV/2026/14", issuing_authority: "Revenue & Property Tax Wing (Demo ULB)",
      summary_text: "Standard prototype assessment due date is June 30, 2026 for demonstration records. Taxpayers can use Quick Property Lookup or Citizen Login to verify dues.",
      publication_date: "2026-05-15", effective_date: "2026-06-30", attachment_url: null, verification_status: "DEMO_ANNOUNCEMENT",
    },
    {
      notice_code: "NTC-2026-004", jurisdiction_id: null, category: "Maintenance",
      title: "XAMPP & Local Sandbox Gateway Verification Schedule",
      ref_no: "DEMO/IT/2026/07", issuing_authority: "Portal Infrastructure Team (Prototype)",
      summary_text: "Online sandbox verification uses demo OTP 1234 and does not process live bank/UPI settlements. Staff counter receipts are verified via Cashier Reconciliation.",
      publication_date: "2026-06-01", effective_date: "2026-06-01", attachment_url: null, verification_status: "DEMO_ANNOUNCEMENT",
    },
  ];
}

function getDefaultHelpdeskTickets() {
  return [{
    ticket_no: "TKT-2026-1001", requester_name: "Kiran Sharma (Demo)", requester_email: "kiran.demo@example.com",
    category: "Assessment Inquiry", subject: "How to check which methodology applies to my municipality?",
    status: "Resolved", staff_response: "Select your State and Municipality in the top header and open the Tax Calculator or Property Tax tab.",
    created_at: "2026-05-20",
  }];
}

function maskOwnerNameClient(name) {
  const s = String(name || "").trim();
  if (s.length <= 2) return (s[0] || "*") + "*";
  return s[0] + "*".repeat(Math.min(8, s.length - 2)) + s[s.length - 1];
}

function switchPublicTab(tabName) {
  document.querySelectorAll("#pubNavTabs .pub-nav-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.pubTab === tabName);
  });
  document.querySelectorAll("#publicPortalShell .tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `pub-tab-${tabName}`);
  });
  window.scrollTo({ top: 0, behavior: "auto" });
}

async function loadPublicOverview() {
  if (useMysqlBackend) {
    try {
      const res = await callApi("public_overview");
      if (res.jurisdictions && res.jurisdictions.length) jurisdictions = res.jurisdictions;
      if (res.wards && res.wards.length) wards = res.wards;
      publicStats = res.stats || publicStats;
      publicUlbSummary = res.ulbSummary || [];
      publicNotices = res.notices || [];
    } catch {
      jurisdictions = getDefaultJurisdictions();
      wards = getDefaultWards();
      publicNotices = getDefaultPublicNotices();
    }
  } else {
    jurisdictions = loadJsonStorage(STORAGE_KEYS.JURISDICTIONS, getDefaultJurisdictions);
    wards = loadJsonStorage(STORAGE_KEYS.WARDS, getDefaultWards);
    const allProps = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
    const totalAssessed = allProps.reduce((s, p) => s + Number((p.tax && p.tax.totalTax) || 0), 0);
    const totalCollected = allProps.filter((p) => p.status === "Paid").reduce((s, p) => s + Number((p.tax && p.tax.totalTax) || 0), 0);
    publicStats = {
      totalProperties: allProps.length,
      totalAssessed,
      totalCollected,
      pendingProperties: allProps.filter((p) => p.status !== "Paid").length,
      overdueProperties: allProps.filter((p) => p.status === "Overdue").length,
      collectionEfficiencyPct: totalAssessed > 0 ? Number(((totalCollected / totalAssessed) * 100).toFixed(1)) : 0,
      activeJurisdictions: jurisdictions.length,
    };
    publicUlbSummary = jurisdictions.map((j) => {
      const jp = allProps.filter((p) => Number(p.jurisdictionId || 1) === Number(j.id));
      const a = jp.reduce((s, p) => s + Number((p.tax && p.tax.totalTax) || 0), 0);
      const c = jp.filter((p) => p.status === "Paid").reduce((s, p) => s + Number((p.tax && p.tax.totalTax) || 0), 0);
      return {
        jurisdictionCode: j.jurisdiction_code, stateName: j.state_name, cityName: j.city_name,
        ulbName: j.ulb_name, propertiesCount: jp.length, assessedTotal: a, collectedTotal: c,
        efficiencyPct: a > 0 ? Number(((c / a) * 100).toFixed(1)) : 0,
      };
    });
    publicNotices = loadJsonStorage(STORAGE_KEYS.PUBLIC_NOTICES, getDefaultPublicNotices);
  }

  populatePublicSelectors();
  renderPublicDashboardSections();
}

function populatePublicSelectors() {
  const list = (jurisdictions && jurisdictions.length) ? jurisdictions : getDefaultJurisdictions();
  const stateSel = document.getElementById("pubStateSelect");
  const jurSel = document.getElementById("pubJurisdictionSelect");
  const calcJurSel = document.getElementById("pubCalcJur");
  if (!stateSel || !jurSel) return;

  const states = [...new Set(list.map((j) => j.state_name))];
  if (!selectedPubState || !states.includes(selectedPubState)) selectedPubState = states[0] || "";
  stateSel.innerHTML = states.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
  stateSel.value = selectedPubState;

  const filteredJurs = list.filter((j) => j.state_name === selectedPubState);
  jurSel.innerHTML = filteredJurs.map((j) => `<option value="${j.id}">${escapeHtml(j.ulb_name)}</option>`).join("");
  if (!filteredJurs.some((j) => Number(j.id) === Number(selectedPubJurId))) {
    selectedPubJurId = filteredJurs[0] ? filteredJurs[0].id : list[0].id;
  }
  jurSel.value = String(selectedPubJurId);

  if (calcJurSel) {
    calcJurSel.innerHTML = list.map((j) => `<option value="${j.id}">${escapeHtml(j.ulb_name)} (${escapeHtml(j.state_name)})</option>`).join("");
    calcJurSel.value = String(selectedPubJurId);
    syncPubCalcWardZone();
  }
}

function renderPublicDashboardSections() {
  const { jur, ver } = resolveJurisdictionRule(selectedPubJurId);
  const cfg = ver.config || {};
  const badgeHtml = getRuleSourceBadgeHtml(ver.rule_source_type);

  const jurCard = document.getElementById("pubActiveJurCard");
  if (jurCard) {
    jurCard.innerHTML = `
      <p><strong>${escapeHtml(jur.ulb_name)}</strong> (${escapeHtml(jur.state_name)})</p>
      <p><strong>Method:</strong> <span class="badge">${escapeHtml(ver.assessment_method)}</span> <code>${escapeHtml(ver.version_code)}</code></p>
      <p style="margin-top:4px;">${badgeHtml}</p>
      <p class="muted" style="margin:6px 0 0;font-size:0.78rem;">${escapeHtml(jur.governing_act || "")}</p>
    `;
  }

  const ruleDet = document.getElementById("pubJurRuleDetails");
  if (ruleDet) {
    const cessesText = (cfg.cesses || []).map((c) => `${escapeHtml(c.name)} (${c.pct}%)`).join(", ") || "None";
    ruleDet.innerHTML = `
      <div class="payment-summary">
        <p><strong>Municipality:</strong> ${escapeHtml(jur.ulb_name)} &bull; <strong>State:</strong> ${escapeHtml(jur.state_name)} &bull; <strong>Act:</strong> ${escapeHtml(jur.governing_act)}</p>
        <p><strong>Active Version:</strong> <code>${escapeHtml(ver.version_code)}</code> (Effective: ${escapeHtml(ver.effective_from)}) &bull; <strong>Method:</strong> ${escapeHtml(ver.assessment_method)} &bull; ${badgeHtml}</p>
        <p><strong>Category Rates:</strong> Res ${cfg.usageRates ? cfg.usageRates.Residential : "-"}, Mixed ${cfg.usageRates ? cfg.usageRates["Mixed Use"] : "-"}, Com ${cfg.usageRates ? cfg.usageRates.Commercial : "-"}, Ind ${cfg.usageRates ? cfg.usageRates.Industrial : "-"}</p>
        <p><strong>Cesses:</strong> ${cessesText} | <strong>Early Rebate:</strong> ${cfg.earlyRebatePct || 0}% (by ${escapeHtml(cfg.earlyRebateDeadline || "-")}) | <strong>Late Penalty:</strong> ${cfg.latePenaltyPctPerMonth || 0}%/mo</p>
        <p class="muted" style="margin:4px 0 0;"><strong>Citation / Note:</strong> ${escapeHtml(ver.source_citation || "")}</p>
      </div>
    `;
  }

  // Stats
  const setTxt = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  setTxt("pubStatProps", String(publicStats.totalProperties || 0));
  setTxt("pubStatAssessed", formatINR(publicStats.totalAssessed || 0));
  setTxt("pubStatCollected", formatINR(publicStats.totalCollected || 0));
  setTxt("pubStatEff", `${publicStats.collectionEfficiencyPct || 0}%`);
  setTxt("pubStatPending", String(publicStats.pendingProperties || 0));
  setTxt("pubStatUlbs", String(publicStats.activeJurisdictions || 0));

  // Public Reports ULB Table & Contact ULB Directory
  const ulbBody = document.getElementById("pubUlbStatsBody");
  if (ulbBody) {
    ulbBody.innerHTML = publicUlbSummary.length
      ? publicUlbSummary.map((u) => `
          <tr>
            <td>${escapeHtml(u.stateName)}</td>
            <td><strong>${escapeHtml(u.ulbName)}</strong><span class="sub-cell">${escapeHtml(u.jurisdictionCode)} &bull; ${escapeHtml(u.cityName)}</span></td>
            <td>${Number(u.propertiesCount)}</td>
            <td>${formatINR(u.assessedTotal)}</td>
            <td>${formatINR(u.collectedTotal)}</td>
            <td><strong>${u.efficiencyPct}%</strong></td>
          </tr>`).join("")
      : `<tr><td colspan="6" class="empty-state">No database summary rows available.</td></tr>`;
  }

  const contactBody = document.getElementById("pubContactUlbBody");
  if (contactBody) {
    const jList = (jurisdictions && jurisdictions.length) ? jurisdictions : getDefaultJurisdictions();
    contactBody.innerHTML = jList.map((j) => `
      <tr>
        <td><code>${escapeHtml(j.jurisdiction_code)}</code></td>
        <td>${escapeHtml(j.state_name)}</td>
        <td><strong>${escapeHtml(j.ulb_name)}</strong><span class="sub-cell">${escapeHtml(j.city_name)} (${escapeHtml(j.ulb_type || "ULB")})</span></td>
        <td>${escapeHtml(j.governing_act)}</td>
      </tr>`).join("");
  }

  // Latest Home Announcements + Full Notices Table
  const homeFeed = document.getElementById("pubHomeNoticesList");
  if (homeFeed) {
    homeFeed.innerHTML = publicNotices.length
      ? publicNotices.slice(0, 4).map((n) => `
          <div class="pub-notice-row">
            <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
              <strong>${escapeHtml(n.title)}</strong>
              <span class="badge ${n.verification_status === "OFFICIAL_VERIFIED" ? "badge-official" : "badge-demo"}">${n.verification_status === "OFFICIAL_VERIFIED" ? "Official Reference" : "Demo Notice"}</span>
            </div>
            <span class="sub-cell">Ref: ${escapeHtml(n.ref_no)} &bull; ${escapeHtml(n.publication_date)} &bull; ${escapeHtml(n.issuing_authority)}</span>
          </div>`).join("")
      : `<p class="empty-state">No public notices published.</p>`;
  }

  renderPublicNoticesTable();
  handlePubTaxCalc(null);
}

function renderPublicNoticesTable() {
  const tbody = document.getElementById("pubNoticesTableBody");
  if (!tbody) return;
  const q = ((document.getElementById("pubNoticeSearch") && document.getElementById("pubNoticeSearch").value) || "").trim().toLowerCase();
  const cat = (document.getElementById("pubNoticeCatFilter") && document.getElementById("pubNoticeCatFilter").value) || "";
  const rows = (publicNotices || []).filter((n) => {
    const matchCat = !cat || n.category === cat;
    const matchQ = !q || [n.title, n.ref_no, n.issuing_authority, n.summary_text].some((v) => String(v || "").toLowerCase().includes(q));
    return matchCat && matchQ;
  });
  tbody.innerHTML = rows.length
    ? rows.map((n) => `
        <tr>
          <td><strong>${escapeHtml(n.ref_no)}</strong><span class="sub-cell">Pub: ${escapeHtml(n.publication_date)}${n.effective_date ? ` | Eff: ${escapeHtml(n.effective_date)}` : ""}</span></td>
          <td><span class="badge">${escapeHtml(n.category)}</span></td>
          <td><strong>${escapeHtml(n.title)}</strong><span class="sub-cell">${escapeHtml(n.summary_text)}</span>${n.attachment_url ? `<a href="${escapeHtml(n.attachment_url)}" target="_blank" rel="noopener" style="font-size:0.78rem;">View Reference Portal &rarr;</a>` : ""}</td>
          <td>${escapeHtml(n.issuing_authority)}</td>
          <td><span class="badge ${n.verification_status === "OFFICIAL_VERIFIED" ? "badge-official" : "badge-demo"}">${n.verification_status === "OFFICIAL_VERIFIED" ? "Official Verified Ref" : "Demo Announcement"}</span></td>
        </tr>`).join("")
    : `<tr><td colspan="5" class="empty-state">No notices match the selected filter.</td></tr>`;
}

function syncPubCalcWardZone() {
  const jurSel = document.getElementById("pubCalcJur");
  const wardEl = document.getElementById("pubCalcWard");
  const zoneEl = document.getElementById("pubCalcZone");
  if (!jurSel || !wardEl || !zoneEl) return;
  const jurId = Number(jurSel.value || 1);
  const { jur, ver } = resolveJurisdictionRule(jurId);

  const wOpts = (wards || []).filter((w) => !w.jurisdiction_id || Number(w.jurisdiction_id) === jurId);
  wardEl.innerHTML = (wOpts.length ? wOpts : getDefaultWards().slice(0, 5)).map((w) => `<option value="${escapeHtml(w.ward_name)}">${escapeHtml(w.ward_name)}</option>`).join("");
  const zOpts = (jur.zones && jur.zones.length) ? jur.zones : [{ zone_name: "Central Zone" }];
  zoneEl.innerHTML = zOpts.map((z) => `<option value="${escapeHtml(z.zone_name)}">${escapeHtml(z.zone_name)}</option>`).join("");

  const method = String(ver.assessment_method || "UAV").toUpperCase();
  const gvG = document.getElementById("pubCalcGvGroup");
  const arvG = document.getElementById("pubCalcArvGroup");
  if (gvG) gvG.classList.toggle("method-highlight", method === "CV");
  if (arvG) arvG.classList.toggle("method-highlight", method === "ARV");

  const banner = document.getElementById("pubCalcRuleBanner");
  if (banner) {
    banner.innerHTML = `<span class="badge">${escapeHtml(method)}</span> <code>${escapeHtml(ver.version_code)}</code> ${getRuleSourceBadgeHtml(ver.rule_source_type)}`;
  }
}

async function handlePubTaxCalc(event) {
  if (event) event.preventDefault();
  const jurSel = document.getElementById("pubCalcJur");
  if (!jurSel) return;
  const payload = {
    jurisdictionId: Number(jurSel.value || 1),
    ward: document.getElementById("pubCalcWard").value,
    zone: document.getElementById("pubCalcZone").value,
    propertyType: document.getElementById("pubCalcType").value,
    constructionType: document.getElementById("pubCalcConst").value,
    areaSqFt: Number(document.getElementById("pubCalcArea").value || 1000),
    parkingSqFt: Number(document.getElementById("pubCalcParking").value || 0),
    floors: Number(document.getElementById("pubCalcFloors").value || 1),
    constructionYear: document.getElementById("pubCalcYear").value ? Number(document.getElementById("pubCalcYear").value) : null,
    guidanceValuePerSqFt: document.getElementById("pubCalcGuidanceVal").value ? Number(document.getElementById("pubCalcGuidanceVal").value) : null,
    annualRentValue: document.getElementById("pubCalcRentVal").value ? Number(document.getElementById("pubCalcRentVal").value) : null,
    exemptionCategory: document.getElementById("pubCalcExemption").value,
    dueDate: document.getElementById("pubCalcDueDate").value,
    selfOccupied: document.getElementById("pubCalcSelfOcc").checked,
    status: "Pending",
  };

  let tax = calculateTaxBreakdown(payload);
  if (event && useMysqlBackend && csrfToken) {
    try {
      const res = await callApi("calculate_public_tax", payload);
      if (res && res.breakdown) tax = res.breakdown;
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  const box = document.getElementById("pubCalcBreakdownBox");
  if (!box) return;
  const cessHtml = (tax.cessBreakdown || []).map((c) => `<div class="preview-row"><span>${escapeHtml(c.name)} (${c.pct}%)</span><span>+ ${formatINR(c.amount)}</span></div>`).join("");
  box.innerHTML = `
    <div class="preview-row"><span>Municipality</span><span><strong>${escapeHtml(tax.jurisdictionCode)}</strong></span></div>
    <div class="preview-row"><span>Rule Version</span><span><code>${escapeHtml(tax.versionCode)}</code> ${getRuleSourceBadgeHtml(tax.ruleSourceType)}</span></div>
    <div class="preview-row"><span>Assessed Value (${escapeHtml(tax.assessmentMethod)})</span><span>${formatINR(tax.assessedAnnualValue)}</span></div>
    <div class="preview-row"><span>Depreciation / Allowance</span><span>- ${formatINR(tax.depreciationAmount || 0)}</span></div>
    <div class="preview-row"><span>Gross Base Tax</span><span>${formatINR(tax.grossBaseTax)}</span></div>
    <div class="preview-row"><span>Rebates &amp; Exemptions</span><span>- ${formatINR((tax.rebate || 0) + (tax.earlyRebate || 0) + (tax.exemptionDiscount || 0))}</span></div>
    ${cessHtml}
    <div class="preview-row"><span>Simulated Penalty / Interest</span><span>+ ${formatINR(tax.penalty || 0)}</span></div>
    <div class="preview-total"><span>Estimated Tax Payable</span><span>${formatINR(tax.totalTax)}</span></div>
    <p class="muted" style="margin:6px 0 0;font-size:0.76rem;">${escapeHtml(tax.sourceCitation || "")}</p>
  `;
}

async function handlePubQuickSearch(event) {
  event.preventDefault();
  const q = document.getElementById("pubQuickSearchInput").value.trim().toUpperCase();
  const box = document.getElementById("pubQuickSearchResult");
  box.classList.remove("hidden");

  if (useMysqlBackend) {
    try {
      const res = await callApi("public_property_lookup", null, { query: q });
      const r = res.result;
      if (res.recordType === "property") {
        box.innerHTML = `
          <p><strong>Property Found:</strong> ${escapeHtml(r.referenceNo)} (Assessment No: <code>${escapeHtml(r.assessmentNumber)}</code>)</p>
          <p><strong>Municipality:</strong> ${escapeHtml(r.jurisdictionName)} | <strong>Ward:</strong> ${escapeHtml(r.ward)} | <strong>Owner (Masked):</strong> ${escapeHtml(r.maskedOwner)}</p>
          <p><strong>Annual Assessed Tax:</strong> ${formatINR(r.totalAssessed)} | <strong>Outstanding Due:</strong> <strong>${formatINR(r.outstandingDue)}</strong> (${escapeHtml(r.paymentStatus)})</p>
          <p><strong>Due Date:</strong> ${escapeHtml(r.dueDate)} | <strong>Basis:</strong> ${escapeHtml(r.assessmentMethod)} (<code>${escapeHtml(r.versionCode)}</code>)</p>
          <button type="button" class="btn btn-sm btn-success" data-open-auth="citizen">Citizen Login to View Full Dossier / Pay</button>
        `;
      } else {
        box.innerHTML = `
          <p><strong>Reference:</strong> ${escapeHtml(r.referenceNo)} (${escapeHtml(r.requestType)}) &bull; <strong>Applicant (Masked):</strong> ${escapeHtml(r.maskedApplicant)}</p>
          <p><strong>Subject:</strong> ${escapeHtml(r.subject)} &bull; <strong>Status:</strong> <span class="badge">${escapeHtml(r.status)}</span></p>
          <p><strong>Remarks:</strong> ${escapeHtml(r.remarks)}</p>
        `;
      }
      return;
    } catch (err) {
      box.innerHTML = `<p class="auth-alert" style="margin:0;">${escapeHtml(err.message)}</p>`;
      return;
    }
  }

  // Offline Demo Fallback (PII Masked)
  const props = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties);
  const prop = props.find((p) => p.id.toUpperCase() === q || (`ASS-${p.id}`).toUpperCase() === q);
  if (prop) {
    box.innerHTML = `
      <p><strong>Property Found:</strong> ${escapeHtml(prop.id)} (Assessment No: <code>ASS-${escapeHtml(prop.id)}</code>)</p>
      <p><strong>Ward:</strong> ${escapeHtml(prop.ward)} | <strong>Owner (Masked):</strong> ${escapeHtml(maskOwnerNameClient(prop.ownerName))}</p>
      <p><strong>Assessed Tax:</strong> ${formatINR(prop.tax.totalTax)} | <strong>Outstanding Due:</strong> <strong>${prop.status === "Paid" ? "₹0" : formatINR(prop.tax.totalTax)}</strong> (${escapeHtml(prop.status)})</p>
      <button type="button" class="btn btn-sm btn-success" data-open-auth="citizen">Citizen Login to View Full Dossier / Pay</button>
    `;
    return;
  }
  const grv = loadJsonStorage(STORAGE_KEYS.GRIEVANCES, createInitialGrievances).find((g) => g.application_no.toUpperCase() === q);
  if (grv) {
    box.innerHTML = `<p><strong>Application:</strong> ${escapeHtml(grv.application_no)} (${escapeHtml(grv.request_type)}) &bull; <strong>Status:</strong> <span class="badge">${escapeHtml(grv.status)}</span></p><p><strong>Subject:</strong> ${escapeHtml(grv.subject)}</p>`;
    return;
  }
  const tkt = loadJsonStorage(STORAGE_KEYS.HELPDESK, getDefaultHelpdeskTickets).find((tItem) => tItem.ticket_no.toUpperCase() === q);
  if (tkt) {
    box.innerHTML = `<p><strong>Ticket:</strong> ${escapeHtml(tkt.ticket_no)} &bull; <strong>Status:</strong> <span class="badge">${escapeHtml(tkt.status)}</span></p><p><strong>Response:</strong> ${escapeHtml(tkt.staff_response || "Queued")}</p>`;
    return;
  }
  box.innerHTML = `<p class="auth-alert" style="margin:0;">No matching Property ID, Assessment Number, Application No, or Ticket No found.</p>`;
}

async function handlePubReceiptVerify(event) {
  event.preventDefault();
  const rcptNo = document.getElementById("pubReceiptInput").value.trim().toUpperCase();
  const box = document.getElementById("pubReceiptResult");
  box.classList.remove("hidden");

  if (useMysqlBackend) {
    try {
      const res = await callApi("public_receipt_verify", null, { receiptNo: rcptNo });
      const r = res.receipt;
      box.innerHTML = `
        <p><span class="badge badge-paid">VERIFIED RECEIPT</span> <strong>${escapeHtml(r.receiptNo)}</strong> &bull; Property: <strong>${escapeHtml(r.propertyCode)}</strong></p>
        <p><strong>Taxpayer (Masked):</strong> ${escapeHtml(r.maskedTaxpayer)} | <strong>Amount Paid:</strong> ${formatINR(r.totalAmount)} | <strong>Txn:</strong> <code>${escapeHtml(r.transactionId)}</code></p>
        <p><strong>SHA-256 Verification Hash:</strong> <code>${escapeHtml(r.verificationHash)}</code></p>
      `;
      return;
    } catch (err) {
      box.innerHTML = `<p class="auth-alert" style="margin:0;">${escapeHtml(err.message)}</p>`;
      return;
    }
  }

  const prop = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties).find((p) => p.receiptNo && p.receiptNo.toUpperCase() === rcptNo);
  if (!prop) {
    box.innerHTML = `<p class="auth-alert" style="margin:0;">Receipt not found in verified local demo ledger.</p>`;
    return;
  }
  box.innerHTML = `
    <p><span class="badge badge-paid">VERIFIED DEMO RECEIPT</span> <strong>${escapeHtml(prop.receiptNo)}</strong> &bull; Property: <strong>${escapeHtml(prop.id)}</strong></p>
    <p><strong>Taxpayer (Masked):</strong> ${escapeHtml(maskOwnerNameClient(prop.ownerName))} | <strong>Amount Paid:</strong> ${formatINR(prop.tax.totalTax)}</p>
    <p><strong>Txn ID:</strong> <code>${escapeHtml(prop.transactionId || "-")}</code></p>
  `;
}

async function handlePubHelpdeskSubmit(event) {
  event.preventDefault();
  const payload = {
    jurisdictionId: Number(selectedPubJurId || 1),
    name: document.getElementById("tktName").value.trim(),
    email: document.getElementById("tktEmail").value.trim(),
    phone: document.getElementById("tktPhone").value.trim(),
    category: document.getElementById("tktCategory").value,
    subject: document.getElementById("tktSubject").value.trim(),
    description: document.getElementById("tktDescription").value.trim(),
  };

  if (useMysqlBackend) {
    try {
      const res = await callApi("submit_helpdesk_ticket", payload);
      document.getElementById("pubHelpdeskForm").reset();
      showToast(`Helpdesk Ticket ${res.ticketNo} submitted.`, "success");
      document.getElementById("pubTicketLookupInput").value = res.ticketNo;
      await handlePubTicketLookup();
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }

  const list = loadJsonStorage(STORAGE_KEYS.HELPDESK, getDefaultHelpdeskTickets);
  const ticketNo = `TKT-2026-${Math.floor(1000 + Math.random() * 9000)}`;
  list.unshift({
    ticket_no: ticketNo,
    requester_name: payload.name,
    requester_email: payload.email,
    category: payload.category,
    subject: payload.subject,
    description: payload.description,
    status: "Open",
    staff_response: "Ticket logged in Helpdesk queue.",
    created_at: new Date().toISOString().slice(0, 10),
  });
  saveJsonStorage(STORAGE_KEYS.HELPDESK, list);
  document.getElementById("pubHelpdeskForm").reset();
  document.getElementById("pubTicketLookupInput").value = ticketNo;
  showToast(`Helpdesk Ticket ${ticketNo} submitted.`, "success");
  await handlePubTicketLookup();
}

async function handlePubTicketLookup(event) {
  if (event) event.preventDefault();
  const tNo = document.getElementById("pubTicketLookupInput").value.trim().toUpperCase();
  const box = document.getElementById("pubTicketLookupResult");
  if (!tNo || !box) return;
  box.classList.remove("hidden");

  if (useMysqlBackend) {
    try {
      const res = await callApi("lookup_helpdesk_ticket", null, { ticketNo: tNo });
      const tk = res.ticket;
      box.innerHTML = `
        <p><strong>${escapeHtml(tk.ticketNo)}</strong> &bull; <span class="badge">${escapeHtml(tk.status)}</span></p>
        <p><strong>Category:</strong> ${escapeHtml(tk.category)} | <strong>Subject:</strong> ${escapeHtml(tk.subject)}</p>
        <p><strong>Helpdesk Response:</strong> ${escapeHtml(tk.staffResponse)}</p>
      `;
      return;
    } catch (err) {
      box.innerHTML = `<p class="auth-alert" style="margin:0;">${escapeHtml(err.message)}</p>`;
      return;
    }
  }

  const tk = loadJsonStorage(STORAGE_KEYS.HELPDESK, getDefaultHelpdeskTickets).find((x) => x.ticket_no.toUpperCase() === tNo);
  if (!tk) {
    box.innerHTML = `<p class="auth-alert" style="margin:0;">Helpdesk ticket not found.</p>`;
    return;
  }
  box.innerHTML = `
    <p><strong>${escapeHtml(tk.ticket_no)}</strong> &bull; <span class="badge">${escapeHtml(tk.status)}</span></p>
    <p><strong>Subject:</strong> ${escapeHtml(tk.subject)}</p>
    <p><strong>Helpdesk Response:</strong> ${escapeHtml(tk.staff_response || "Queued for review.")}</p>
  `;
}

function openPolicyModal(policyType) {
  const map = {
    privacy: {
      title: "Privacy Policy",
      body: "Public property lookups strictly mask owner names and hide mobile numbers, email addresses, and street addresses. Only authenticated Citizens (for their own properties) and authorized Municipal Staff can access full assessment dossiers.",
    },
    terms: {
      title: "Terms & Conditions",
      body: "This prototype software models municipal property assessment, sandbox payment workflows, and audit logging. It does not confer statutory tax authority or accept live financial payments.",
    },
    disclaimer: {
      title: "Prototype & Non-Official Disclaimer",
      body: "Default presets and sample state templates are provided strictly for demonstration and configuration testing. Only explicitly cited schedules (such as BBMP Act 2020 Sec. 144 UAV reference) summarize published government rules; always verify live official ULB circulars before statutory adoption.",
    },
    accessibility: {
      title: "Accessibility Statement",
      body: "Designed with semantic HTML5 headings, keyboard Escape dismissal for dialogs, aria-live notifications, font scaling (A- / A / A+), and High-Contrast visual mode across English, Kannada, and Hindi.",
    },
  };
  const info = map[policyType] || map.disclaimer;
  document.getElementById("policyModalTitle").textContent = info.title;
  document.getElementById("policyModalBody").textContent = info.body;
  document.getElementById("policyInfoModal").classList.remove("hidden");
}

function initPublicPortalEvents() {
  document.querySelectorAll("#pubNavTabs .pub-nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchPublicTab(btn.dataset.pubTab));
  });
  document.getElementById("publicPortalShell").addEventListener("click", (e) => {
    const navBtn = e.target.closest("[data-pub-nav]");
    if (navBtn) {
      switchPublicTab(navBtn.dataset.pubNav);
      if (navBtn.dataset.pubJump) {
        const target = document.getElementById(navBtn.dataset.pubJump);
        if (target) target.scrollIntoView({ behavior: "smooth" });
      }
      return;
    }
    const jumpBtn = e.target.closest("[data-pub-jump]");
    if (jumpBtn) {
      const target = document.getElementById(jumpBtn.dataset.pubJump);
      if (target) target.scrollIntoView({ behavior: "smooth" });
      return;
    }
    const authBtn = e.target.closest("[data-open-auth]");
    if (authBtn) {
      openAuthGate(authBtn.dataset.openAuth);
      return;
    }
    const polBtn = e.target.closest("[data-policy]");
    if (polBtn) {
      openPolicyModal(polBtn.dataset.policy);
    }
  });

  document.getElementById("pubCitizenLoginBtn").addEventListener("click", () => openAuthGate("citizen"));
  document.getElementById("pubOfficerLoginBtn").addEventListener("click", () => openAuthGate("officer"));
  document.getElementById("heroRegisterPropBtn").addEventListener("click", () => openAuthGate("citizen"));
  document.getElementById("backToPublicBtn").addEventListener("click", () => {
    document.getElementById("authScreen").classList.add("hidden");
    document.getElementById("publicPortalShell").classList.remove("hidden");
  });

  document.getElementById("pubStateSelect").addEventListener("change", (e) => {
    selectedPubState = e.target.value;
    populatePublicSelectors();
    renderPublicDashboardSections();
  });
  document.getElementById("pubJurisdictionSelect").addEventListener("change", (e) => {
    selectedPubJurId = Number(e.target.value || 1);
    const calcJur = document.getElementById("pubCalcJur");
    if (calcJur) {
      calcJur.value = String(selectedPubJurId);
      syncPubCalcWardZone();
    }
    renderPublicDashboardSections();
  });

  document.getElementById("pubCalcJur").addEventListener("change", () => {
    syncPubCalcWardZone();
    handlePubTaxCalc(null);
  });
  ["pubCalcWard", "pubCalcZone", "pubCalcType", "pubCalcConst", "pubCalcArea", "pubCalcParking", "pubCalcFloors", "pubCalcYear", "pubCalcGuidanceVal", "pubCalcRentVal", "pubCalcExemption", "pubCalcDueDate", "pubCalcSelfOcc"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("input", () => handlePubTaxCalc(null));
    el.addEventListener("change", () => handlePubTaxCalc(null));
  });
  document.getElementById("pubTaxCalcForm").addEventListener("submit", handlePubTaxCalc);
  document.getElementById("pubQuickSearchForm").addEventListener("submit", handlePubQuickSearch);
  document.getElementById("pubReceiptVerifyForm").addEventListener("submit", handlePubReceiptVerify);
  document.getElementById("pubNoticeSearch").addEventListener("input", renderPublicNoticesTable);
  document.getElementById("pubNoticeCatFilter").addEventListener("change", renderPublicNoticesTable);
  document.getElementById("pubHelpdeskForm").addEventListener("submit", handlePubHelpdeskSubmit);
  document.getElementById("pubTicketLookupForm").addEventListener("submit", handlePubTicketLookup);

  document.getElementById("closePolicyModal").addEventListener("click", () => document.getElementById("policyInfoModal").classList.add("hidden"));
  document.getElementById("okPolicyModalBtn").addEventListener("click", () => document.getElementById("policyInfoModal").classList.add("hidden"));
}

// ==========================================================================
// 12. DELETE MODAL & INITIALIZATION
// ==========================================================================
function openDeleteModal(propertyId) {
  const prop = properties.find((p) => p.id === propertyId);
  if (!prop) return;
  pendingDeleteId = propertyId;
  document.getElementById("deleteConfirmText").textContent =
    `Are you sure you want to permanently delete property ${prop.id} (${prop.ownerName})?`;
  document.getElementById("deleteModal").classList.remove("hidden");
}

async function confirmDeleteProperty() {
  if (!pendingDeleteId) return;
  if (useMysqlBackend) {
    try {
      await callApi("delete_property", { id: pendingDeleteId });
      document.getElementById("deleteModal").classList.add("hidden");
      pendingDeleteId = null;
      await loadPortalData();
      showToast("Property deleted from MySQL.", "info");
      return;
    } catch (err) {
      showToast(err.message, "error");
      return;
    }
  }
  const all = loadJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties).filter((p) => p.id !== pendingDeleteId);
  saveJsonStorage(STORAGE_KEYS.PROPS, all);
  appendLocalAudit("DELETE_PROPERTY", "property", pendingDeleteId, `Deleted property ${pendingDeleteId}`);
  document.getElementById("deleteModal").classList.add("hidden");
  pendingDeleteId = null;
  await loadPortalData();
  showToast("Property record deleted.", "info");
}

document.addEventListener("DOMContentLoaded", async () => {
  initAccessibility();
  populateLanguageSelector();
  applyLanguage(currentLang);

  // Auth listeners
  document.getElementById("showLoginTab").addEventListener("click", () => { showAuthPanel("login"); showAuthError(""); showAuthSuccess(""); });
  document.getElementById("showRegisterTab").addEventListener("click", () => { showAuthPanel("register"); showAuthError(""); showAuthSuccess(""); });
  document.getElementById("loginForm").addEventListener("submit", handleLoginSubmit);
  document.getElementById("registerForm").addEventListener("submit", handleRegisterSubmit);
  document.getElementById("setPasswordForm").addEventListener("submit", handleSetPasswordSubmit);
  document.getElementById("cancelSetPasswordBtn").addEventListener("click", () => { pendingPasswordSetupUser = null; showAuthPanel("login"); });
  document.getElementById("googleSignInBtn").addEventListener("click", handleGoogleButtonFallback);

  document.getElementById("logoutBtn").addEventListener("click", async () => {
    if (useMysqlBackend) { try { await callApi("logout"); } catch { /* ignore */ } }
    exitPortal();
  });

  // Notifications dropdown & global modal Escape/outside click handling
  document.getElementById("notifBellBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    document.getElementById("notifDropdown").classList.toggle("hidden");
  });
  document.getElementById("notifDropdown").addEventListener("click", (e) => {
    if (e.target && e.target.id === "markAllNotifsReadBtn") {
      markAllNotificationsRead();
    }
  });
  document.addEventListener("click", (e) => {
    const dd = document.getElementById("notifDropdown");
    const bell = document.getElementById("notifBellBtn");
    if (dd && !dd.classList.contains("hidden") && !dd.contains(e.target) && (!bell || !bell.contains(e.target))) {
      dd.classList.add("hidden");
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.querySelectorAll(".modal-backdrop:not(.hidden)").forEach((modal) => modal.classList.add("hidden"));
      const dd = document.getElementById("notifDropdown");
      if (dd) dd.classList.add("hidden");
    }
  });

  // Google Link Modal
  document.getElementById("linkGoogleBtn").addEventListener("click", () => {
    document.getElementById("googleLinkEmailInput").value = (currentUser && currentUser.email) || "";
    document.getElementById("googleLinkModal").classList.remove("hidden");
  });
  document.getElementById("closeGoogleLinkModal").addEventListener("click", () => document.getElementById("googleLinkModal").classList.add("hidden"));
  document.getElementById("cancelGoogleLinkBtn").addEventListener("click", () => document.getElementById("googleLinkModal").classList.add("hidden"));
  document.getElementById("googleLinkForm").addEventListener("submit", handleGoogleLinkSubmit);

  // Navigation
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });
  document.getElementById("quickAddBtn").addEventListener("click", () => {
    resetPropertyForm();
    document.getElementById("propertyFormDrawer").classList.remove("hidden");
    switchTab("properties");
  });
  document.getElementById("togglePropertyFormBtn").addEventListener("click", () => {
    const drawer = document.getElementById("propertyFormDrawer");
    if (drawer.classList.contains("hidden")) {
      resetPropertyForm();
    }
    drawer.classList.toggle("hidden");
  });
  document.getElementById("viewAllRecordsBtn").addEventListener("click", () => switchTab("properties"));
  document.getElementById("goPaymentsBtn").addEventListener("click", () => switchTab("payments"));

  // Property Form & Preview
  document.getElementById("propertyForm").addEventListener("submit", handlePropertySubmit);
  document.getElementById("cancelEditBtn").addEventListener("click", () => {
    resetPropertyForm();
    document.getElementById("propertyFormDrawer").classList.add("hidden");
  });
  ["areaSqFt", "parkingSqFt", "constructionYear", "guidanceValueSqFt", "annualRentValue", "propertyType", "constructionType", "exemptionCategory", "floors", "dueDate", "selfOccupied", "ward", "zone"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("input", updateLiveTaxPreview);
    el.addEventListener("change", updateLiveTaxPreview);
  });
  const propJurSel = document.getElementById("jurisdictionId");
  if (propJurSel) {
    propJurSel.addEventListener("change", () => {
      syncPropertyWardZoneOptions();
      updateLiveTaxPreview();
    });
  }

  // Search & Filter
  ["searchInput", "filterWard", "filterType", "filterStatus"].forEach((id) => {
    const el = document.getElementById(id);
    el.addEventListener("input", renderRecordsTable);
    el.addEventListener("change", renderRecordsTable);
  });

  // Property Table Actions
  document.getElementById("recordsTableBody").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const { action, id } = btn.dataset;
    if (action === "pay") openPaymentModal(id);
    else if (action === "receipt") openReceiptModal(id);
    else if (action === "review") openPropertyReviewModal(id);
    else if (action === "inspect") openInspectionModal(id);
    else if (action === "dossier") openPropertyDossier(id);
    else if (action === "edit") startEditProperty(id);
    else if (action === "delete") openDeleteModal(id);
  });

  // Dossier & Document Upload
  document.getElementById("closePropDetailsModal").addEventListener("click", () => document.getElementById("propertyDetailsModal").classList.add("hidden"));
  document.getElementById("uploadDocForm").addEventListener("submit", handleDocumentUpload);

  // Payment Lookup & Modal
  document.getElementById("lookupPayForm").addEventListener("submit", handleLookupSubmit);
  document.getElementById("tab-payments").addEventListener("click", (e) => {
    const payBtn = e.target.closest("button[data-pay-id]");
    const rcptBtn = e.target.closest("button[data-rcpt-id]");
    const reconBtn = e.target.closest("button[data-recon-rcpt]");
    const rfdReqBtn = e.target.closest("button[data-refund-rcpt]");
    const rfdProcBtn = e.target.closest("button[data-process-refund]");
    if (payBtn) openPaymentModal(payBtn.dataset.payId);
    if (rcptBtn) openReceiptModal(rcptBtn.dataset.rcptId);
    if (reconBtn) openReconcileModal(reconBtn.dataset.reconRcpt, reconBtn.dataset.reconProp);
    if (rfdReqBtn) openRefundRequestModal(rfdReqBtn.dataset.refundRcpt, rfdReqBtn.dataset.refundProp, rfdReqBtn.dataset.refundAmt);
    if (rfdProcBtn) openRefundReviewModal(rfdProcBtn.dataset.processRefund);
  });

  // Step 3 Modals: Property Review, Inspection, Reconciliation, Refund Request & Review
  document.getElementById("propertyReviewForm").addEventListener("submit", handlePropertyReviewSubmit);
  document.getElementById("closePropReviewModal").addEventListener("click", () => document.getElementById("propertyReviewModal").classList.add("hidden"));
  document.getElementById("cancelPropReviewBtn").addEventListener("click", () => document.getElementById("propertyReviewModal").classList.add("hidden"));

  document.getElementById("inspectionForm").addEventListener("submit", handleInspectionSubmit);
  document.getElementById("closeInspectionModal").addEventListener("click", () => document.getElementById("inspectionModal").classList.add("hidden"));
  document.getElementById("cancelInspectionBtn").addEventListener("click", () => document.getElementById("inspectionModal").classList.add("hidden"));

  document.getElementById("reconcileForm").addEventListener("submit", handleReconcileSubmit);
  document.getElementById("closeReconcileModal").addEventListener("click", () => document.getElementById("reconcileModal").classList.add("hidden"));
  document.getElementById("cancelReconcileBtn").addEventListener("click", () => document.getElementById("reconcileModal").classList.add("hidden"));

  document.getElementById("refundRequestForm").addEventListener("submit", handleRefundRequestSubmit);
  document.getElementById("closeRefundRequestModal").addEventListener("click", () => document.getElementById("refundRequestModal").classList.add("hidden"));
  document.getElementById("cancelRefundRequestBtn").addEventListener("click", () => document.getElementById("refundRequestModal").classList.add("hidden"));

  document.getElementById("refundRevStatus").addEventListener("change", toggleRefundSettlementFields);
  document.getElementById("refundReviewForm").addEventListener("submit", handleRefundReviewSubmit);
  document.getElementById("closeRefundReviewModal").addEventListener("click", () => document.getElementById("refundReviewModal").classList.add("hidden"));
  document.getElementById("cancelRefundReviewBtn").addEventListener("click", () => document.getElementById("refundReviewModal").classList.add("hidden"));

  document.getElementById("wardsAdminTableBody").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-save-ward]");
    if (btn) handleWardSave(btn.dataset.saveWard);
  });
  document.getElementById("gatewayMode").addEventListener("change", toggleSandboxOtpField);
  document.getElementById("paymentForm").addEventListener("submit", handlePaymentSubmit);
  document.getElementById("closePaymentModal").addEventListener("click", () => document.getElementById("paymentModal").classList.add("hidden"));
  document.getElementById("cancelPaymentBtn").addEventListener("click", () => document.getElementById("paymentModal").classList.add("hidden"));

  // Receipt Modal
  document.getElementById("closeReceiptModal").addEventListener("click", () => document.getElementById("receiptModal").classList.add("hidden"));
  document.getElementById("closeReceiptBtn2").addEventListener("click", () => document.getElementById("receiptModal").classList.add("hidden"));
  document.getElementById("printReceiptBtn").addEventListener("click", () => window.print());

  // Tax Engine & Multi-Jurisdiction Rules
  document.getElementById("taxRulesForm").addEventListener("submit", handleSaveTaxRules);
  const engJurSel = document.getElementById("engineJurisdictionSelect");
  if (engJurSel) {
    engJurSel.addEventListener("change", (e) => {
      selectedEngineJurisdictionId = Number(e.target.value || 1);
      populateTaxEngineForm();
    });
  }
  const addJurBtn = document.getElementById("addJurisdictionToggleBtn");
  if (addJurBtn) {
    addJurBtn.addEventListener("click", () => document.getElementById("newJurisdictionForm").classList.toggle("hidden"));
  }
  const cancelNewJurBtn = document.getElementById("cancelNewJurBtn");
  if (cancelNewJurBtn) {
    cancelNewJurBtn.addEventListener("click", () => document.getElementById("newJurisdictionForm").classList.add("hidden"));
  }
  const newJurForm = document.getElementById("newJurisdictionForm");
  if (newJurForm) {
    newJurForm.addEventListener("submit", handleNewJurisdictionSubmit);
  }
  const verTbody = document.getElementById("ruleVersionsTableBody");
  if (verTbody) {
    verTbody.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-activate-ver]");
      if (btn) activateRuleVersion(btn.dataset.activateVer);
    });
  }

  // Grievances, Profile, Mutations & Notice Replies
  document.getElementById("toggleProfileEditBtn").addEventListener("click", () => {
    const f = document.getElementById("profileForm");
    if (f.classList.contains("hidden") && currentUser) {
      document.getElementById("profFullName").value = currentUser.fullName || "";
      document.getElementById("profPhone").value = currentUser.phone || "";
      document.getElementById("profEmail").value = currentUser.email || "";
      document.getElementById("profLang").value = currentUser.preferredLanguage || currentLang;
    }
    f.classList.toggle("hidden");
  });
  document.getElementById("cancelProfileBtn").addEventListener("click", () => document.getElementById("profileForm").classList.add("hidden"));
  document.getElementById("profileForm").addEventListener("submit", handleProfileSubmit);

  document.getElementById("grievanceType").addEventListener("change", (e) => {
    const g = document.getElementById("grievancePreDepositGroup");
    if (g) g.classList.toggle("hidden", e.target.value !== "Assessment Appeal");
  });
  document.getElementById("grievanceForm").addEventListener("submit", handleGrievanceSubmit);
  document.getElementById("mutationForm").addEventListener("submit", handleMutationSubmit);
  document.getElementById("mutationsTableBody").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-review-mut]");
    if (btn) openMutationReviewModal(btn.dataset.reviewMut);
  });
  document.getElementById("mutationReviewForm").addEventListener("submit", handleMutationReviewSubmit);
  document.getElementById("closeMutationReviewModal").addEventListener("click", () => document.getElementById("mutationReviewModal").classList.add("hidden"));
  document.getElementById("cancelMutationReviewBtn").addEventListener("click", () => document.getElementById("mutationReviewModal").classList.add("hidden"));

  document.getElementById("municipalNoticesBody").addEventListener("click", (e) => {
    const replyBtn = e.target.closest("button[data-reply-notice]");
    if (replyBtn) { openNoticeReplyModal(replyBtn.dataset.replyNotice); return; }
    const resBtn = e.target.closest("button[data-resolve-notice]");
    if (resBtn) handleResolveMunicipalNotice(resBtn.dataset.resolveNotice, resBtn.dataset.noticeStatus);
  });
  document.getElementById("openIssueNoticeModalBtn")?.addEventListener("click", () => openIssueNoticeModal(""));
  document.getElementById("issueNoticeForm")?.addEventListener("submit", handleIssueNoticeSubmit);
  document.getElementById("closeIssueNoticeModal")?.addEventListener("click", () => document.getElementById("issueNoticeModal").classList.add("hidden"));
  document.getElementById("cancelIssueNoticeBtn")?.addEventListener("click", () => document.getElementById("issueNoticeModal").classList.add("hidden"));
  document.getElementById("defaultersTableBody")?.addEventListener("click", (e) => {
    const nBtn = e.target.closest("button[data-issue-notice-prop]");
    if (nBtn) { openIssueNoticeModal(nBtn.dataset.issueNoticeProp); return; }
    const iBtn = e.target.closest("button[data-inspect-id]");
    if (iBtn) openInspectionModal(iBtn.dataset.inspectId);
  });
  document.getElementById("propDetailsBody").addEventListener("click", (e) => {
    const vBtn = e.target.closest("button[data-verify-doc]");
    if (vBtn) handleVerifyDocument(Number(vBtn.dataset.verifyDoc), vBtn.dataset.verifyStatus);
  });
  document.getElementById("pubNoticeAdminForm")?.addEventListener("submit", handlePublishPublicNotice);
  document.getElementById("adminHelpdeskBody")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-reply-ticket]");
    if (btn) openHelpdeskReplyModal(btn.dataset.replyTicket);
  });
  document.getElementById("helpdeskReplyForm")?.addEventListener("submit", handleHelpdeskReplySubmit);
  document.getElementById("closeHelpdeskReplyModal")?.addEventListener("click", () => document.getElementById("helpdeskReplyModal").classList.add("hidden"));
  document.getElementById("cancelHelpdeskReplyBtn")?.addEventListener("click", () => document.getElementById("helpdeskReplyModal").classList.add("hidden"));
  document.getElementById("systemMastersForm")?.addEventListener("submit", handleSaveSystemMaster);
  document.getElementById("noticeReplyForm").addEventListener("submit", handleNoticeReplySubmit);
  document.getElementById("closeNoticeReplyModal").addEventListener("click", () => document.getElementById("noticeReplyModal").classList.add("hidden"));
  document.getElementById("cancelNoticeReplyBtn").addEventListener("click", () => document.getElementById("noticeReplyModal").classList.add("hidden"));
  document.getElementById("grievancesTableBody").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-review-app]");
    if (!btn) return;
    const g = grievances.find((item) => item.application_no === btn.dataset.reviewApp);
    if (!g) return;
    document.getElementById("reviewAppNo").value = g.application_no;
    document.getElementById("reviewStatusSelect").value = g.status;
    document.getElementById("reviewRemarksInput").value = g.officer_remarks || "";
    document.getElementById("grievanceReviewModal").classList.remove("hidden");
  });
  document.getElementById("grievanceReviewForm").addEventListener("submit", handleGrievanceReviewSubmit);
  document.getElementById("closeGrievanceReviewModal").addEventListener("click", () => document.getElementById("grievanceReviewModal").classList.add("hidden"));
  document.getElementById("cancelGrievanceReviewBtn").addEventListener("click", () => document.getElementById("grievanceReviewModal").classList.add("hidden"));

  // Reports & CSV/PDF Export
  document.getElementById("dashExportCsvBtn").addEventListener("click", exportPropertiesCsv);
  document.getElementById("reportTypeSelect").addEventListener("change", () => { TABLE_STATE.reports.sortKey = null; TABLE_STATE.reports.page = 1; renderSelectedReport(false); });
  document.getElementById("reportJurisdictionFilter")?.addEventListener("change", () => { TABLE_STATE.reports.page = 1; renderSelectedReport(false); });
  document.getElementById("reportYearFilter")?.addEventListener("change", () => { TABLE_STATE.reports.page = 1; renderSelectedReport(false); });
  document.getElementById("reportMethodFilter")?.addEventListener("change", () => { TABLE_STATE.reports.page = 1; renderSelectedReport(false); });
  document.getElementById("reportSearchInput").addEventListener("input", () => { TABLE_STATE.reports.page = 1; renderSelectedReport(true); });
  document.getElementById("refreshReportBtn").addEventListener("click", () => renderSelectedReport(false));

  // Global Column Sort Delegation
  document.addEventListener("click", (e) => {
    const th = e.target.closest("th[data-sort-table]");
    if (!th) return;
    const tbl = th.dataset.sortTable;
    const key = th.dataset.sortKey;
    const st = TABLE_STATE[tbl];
    if (!st) return;
    if (String(st.sortKey) === String(key)) {
      st.sortDir = st.sortDir === "asc" ? "desc" : "asc";
    } else {
      st.sortKey = key;
      st.sortDir = "asc";
    }
    st.page = 1;
    if (tbl === "properties") renderRecordsTable();
    else if (tbl === "payments") renderPaymentsSection();
    else if (tbl === "audit") renderAuditLogsTable();
    else if (tbl === "reports") renderSelectedReport(true);
  });
  document.getElementById("exportReportCsvBtn").addEventListener("click", () => {
    downloadCsvFile("municipal-report.csv", currentReportRows.headers, currentReportRows.rows);
    showToast("Report CSV exported.", "success");
  });
  document.getElementById("printReportPdfBtn").addEventListener("click", printReportAsPdf);

  // Admin & Backup
  document.getElementById("usersAdminTableBody").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-save-user]");
    if (btn) handleAdminUserSave(btn.dataset.saveUser);
  });
  document.getElementById("downloadBackupBtn").addEventListener("click", downloadFullBackup);
  document.getElementById("restoreBackupInput").addEventListener("change", handleRestoreBackup);
  document.getElementById("resetDemoBtn").addEventListener("click", async () => {
    saveJsonStorage(STORAGE_KEYS.PROPS, createInitialSampleProperties());
    saveJsonStorage(STORAGE_KEYS.GRIEVANCES, createInitialGrievances());
    saveJsonStorage(STORAGE_KEYS.RULES, getDefaultTaxRules());
    appendLocalAudit("RESET_DEMO", "database", "local", "Restored demo property and grievance dataset");
    await loadPortalData();
    showToast("Demo data restored.", "info");
  });

  // Delete Modal
  document.getElementById("confirmDeleteBtn").addEventListener("click", confirmDeleteProperty);
  document.getElementById("cancelDeleteBtn").addEventListener("click", () => document.getElementById("deleteModal").classList.add("hidden"));
  document.getElementById("closeDeleteModal").addEventListener("click", () => document.getElementById("deleteModal").classList.add("hidden"));

  // Public Website Initialization
  initPublicPortalEvents();

  // Backend Detection & Initial Session Check
  await detectBackend();
  await loadPublicOverview();
  setTimeout(initGoogleSignIn, 800);

  if (useMysqlBackend) {
    try {
      const me = await callApi("me");
      if (me.user && me.user.hasPassword) await enterPortal(me.user);
    } catch { /* stay on public homepage */ }
  } else {
    const localUsers = getLocalUsers();
    document.getElementById("regRoleGroup").classList.add("hidden");
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.SESSION);
      if (saved) {
        const parsed = JSON.parse(saved);
        const match = localUsers.find((u) => u.username === parsed.username && Boolean(u.password) && u.isActive !== false);
        if (match) await enterPortal({ ...match, hasPassword: true });
      }
    } catch { /* stay on public homepage */ }
  }
});
