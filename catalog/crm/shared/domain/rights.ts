// The two rights that the settings of the CRM open or close. The server decides with these
// functions (policies of `records`), and a page hides with the same ones what would be refused.

/** Who changes a deal: everyone who writes, or its owner and the managers. */
export type ChangeDeals = "all" | "owner";
/** Who imports, exports and deletes: everyone who writes, or the managers. */
export type Manage = "all" | "managers";

export interface Actor {
  id: string;
  manager: boolean;
}

/** A deal that nobody owns is anyone's to take. */
export const mayChangeDeal = (who: Actor, rule: ChangeDeals, ownerId: string | null): boolean =>
  rule === "all" || who.manager || ownerId === null || ownerId === who.id;

export const mayManage = (who: Actor, rule: Manage): boolean => rule === "all" || who.manager;
