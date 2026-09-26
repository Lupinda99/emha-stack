// Lesbare Namen der häufigsten Microsoft-365-SKUs (skuPartNumber → Produktname). Graph liefert in
// subscribedSkus nur die technische Kennung; die vollständige Liste veröffentlicht Microsoft als
// CSV („Product names and service plan identifiers for licensing"). Unbekannte Kennungen zeigen wir
// unverändert — lieber „SPE_E5" als ein geratener Name.
"use strict";

const FRIENDLY = {
  O365_BUSINESS_ESSENTIALS: "Microsoft 365 Business Basic",
  O365_BUSINESS_PREMIUM: "Microsoft 365 Business Standard",
  SPB: "Microsoft 365 Business Premium",
  O365_BUSINESS: "Microsoft 365 Apps for business",
  SMB_BUSINESS: "Microsoft 365 Apps for business",
  OFFICESUBSCRIPTION: "Microsoft 365 Apps for enterprise",
  STANDARDPACK: "Office 365 E1",
  ENTERPRISEPACK: "Office 365 E3",
  ENTERPRISEPREMIUM: "Office 365 E5",
  SPE_E3: "Microsoft 365 E3",
  SPE_E5: "Microsoft 365 E5",
  SPE_F1: "Microsoft 365 F3",
  M365_F1: "Microsoft 365 F1",
  DESKLESSPACK: "Office 365 F3",
  EXCHANGESTANDARD: "Exchange Online (Plan 1)",
  EXCHANGEENTERPRISE: "Exchange Online (Plan 2)",
  EXCHANGEDESKLESS: "Exchange Online Kiosk",
  EXCHANGEARCHIVE_ADDON: "Exchange Online Archiving",
  AAD_PREMIUM: "Microsoft Entra ID P1",
  AAD_PREMIUM_P2: "Microsoft Entra ID P2",
  EMS: "Enterprise Mobility + Security E3",
  EMSPREMIUM: "Enterprise Mobility + Security E5",
  INTUNE_A: "Microsoft Intune Plan 1",
  ATP_ENTERPRISE: "Microsoft Defender for Office 365 (Plan 1)",
  THREAT_INTELLIGENCE: "Microsoft Defender for Office 365 (Plan 2)",
  DEFENDER_ENDPOINT_P1: "Microsoft Defender for Endpoint P1",
  MDE_SMB: "Microsoft Defender for Business",
  MCOEV: "Microsoft Teams Phone Standard",
  MCOPSTN1: "Microsoft Teams Domestic Calling Plan",
  PHONESYSTEM_VIRTUALUSER: "Microsoft Teams Phone Resource Account",
  Microsoft_Teams_Rooms_Basic: "Microsoft Teams Rooms Basic",
  Microsoft_Teams_Rooms_Pro: "Microsoft Teams Rooms Pro",
  TEAMS_EXPLORATORY: "Microsoft Teams Exploratory",
  VISIOCLIENT: "Visio Plan 2",
  PROJECTPROFESSIONAL: "Project Plan 3",
  POWER_BI_STANDARD: "Power BI (kostenlos)",
  POWER_BI_PRO: "Power BI Pro",
  FLOW_FREE: "Power Automate (kostenlos)",
  POWERAPPS_VIRAL: "Power Apps (Testversion)",
  WINDOWS_STORE: "Windows Store for Business",
  RIGHTSMANAGEMENT: "Azure Information Protection P1",
};

// Kostenlose bzw. Test-SKUs mit riesigen Zählern (10 000 „gekauft"): im Import sichtbar, aber nie
// ein Lizenz-Vorschlag — sie sind kein Vertrag, den jemand verlängern müsste.
const FREE = new Set(["FLOW_FREE", "POWER_BI_STANDARD", "POWERAPPS_VIRAL", "TEAMS_EXPLORATORY", "WINDOWS_STORE", "CCIBOTS_PRIVPREV_VIRAL", "POWERAPPS_DEV", "MICROSOFT_BUSINESS_CENTER", "STREAM", "RIGHTSMANAGEMENT_ADHOC"]);

// Dienstpläne, die Entra ID P1 (oder mehr) mitbringen — nur dann gibt es signInActivity und den
// Registrierungsbericht der Authentifizierungsmethoden.
const P1_PLANS = new Set(["AAD_PREMIUM", "AAD_PREMIUM_P2"]);

function friendlyName(partNumber) {
  return FRIENDLY[partNumber] || String(partNumber || "");
}

function isFree(partNumber) {
  return FREE.has(String(partNumber || ""));
}

module.exports = { FRIENDLY, FREE, P1_PLANS, friendlyName, isFree };
