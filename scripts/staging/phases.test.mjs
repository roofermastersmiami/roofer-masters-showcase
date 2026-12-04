import {expect,it} from "vitest";
import {getPrerequisiteJournal} from "./phases.mjs";

const journal={version:"7",dialect:"postgresql",entries:Array.from({length:71},(_,idx)=>({idx,tag:String(idx).padStart(4,"0")}))};
journal.entries[41].tag="0041_company_permit_qualifier_settings";

it("selects exactly migrations 0000 through 0041 for the bootstrap phase",()=>{
  const phase=getPrerequisiteJournal(journal);
  expect(phase.entries).toHaveLength(42);
  expect(phase.entries[0].idx).toBe(0);
  expect(phase.entries.at(-1).idx).toBe(41);
  expect(phase.entries.at(-1).tag).toBe("0041_company_permit_qualifier_settings");
  expect(journal.entries).toHaveLength(71);
});
it("refuses a journal missing the required ownership bootstrap boundary",()=>{
  const broken={...journal,entries:journal.entries.filter(entry=>entry.idx!==41)};
  expect(()=>getPrerequisiteJournal(broken)).toThrow(/boundary is unexpected/i);
});
