import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ColumnMappingProfileConfigSchema, type ColumnMappingProfileConfig } from "@voltquote/schema";

const PRESET_FILES = [
  "microsip_articulos_txt.json",
  "contpaqi_productos_xlsx.json",
  "aspel_sae_inve_xlsx.json",
  "generic_distributor_excel.json",
] as const;

export type BuiltinPresetName =
  | "microsip_articulos_txt"
  | "contpaqi_productos_xlsx"
  | "aspel_sae_inve_xlsx"
  | "generic_distributor_excel";

function presetDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "presets");
}

export function loadBuiltinPreset(name: string): ColumnMappingProfileConfig {
  const file = name.endsWith(".json") ? name : `${name}.json`;
  const raw = JSON.parse(readFileSync(join(presetDir(), file), "utf8"));
  return ColumnMappingProfileConfigSchema.parse(raw);
}

export function listBuiltinPresets(): Array<{ name: BuiltinPresetName; config: ColumnMappingProfileConfig }> {
  return PRESET_FILES.map((file) => ({
    name: file.replace(/\.json$/, "") as BuiltinPresetName,
    config: loadBuiltinPreset(file),
  }));
}
