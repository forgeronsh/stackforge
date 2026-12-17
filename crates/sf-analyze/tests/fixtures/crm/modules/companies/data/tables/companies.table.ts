import { table } from "@stackforge/sdk";
import { Company } from "../../domain/entities/company.entity";

export const companies = table("companies", {
  description: "Companies of the pipeline",
  row: Company,
  indexes: [["siren"]],
});
