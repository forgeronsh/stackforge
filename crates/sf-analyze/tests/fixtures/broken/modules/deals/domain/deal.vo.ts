import { vo, z } from "@stackforge/sdk";
import { things } from "../../stray/index";
import { helper } from "../actions/helper";

export const DealTitle = vo("DealTitle", z.string());
