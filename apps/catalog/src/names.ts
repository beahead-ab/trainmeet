// A vehicle's name in the lists, the headings and on the labels: the litt and the running
// number, "Hbis 2253". The whole EVN has its own row and its own column. The server has the
// same rule in catalog/evn.py (vehicle_name).
import type { Vehicle } from "./api";

/** The last four digits before the check digit of a painted EVN, and a coach's last three, where
 * the fourth belongs to the type and the speed. Every other number, and an EVN without a litt,
 * stands as it is painted (CAT-55). */
export function vehicleName(vehicle: Pick<Vehicle, "litt" | "number">): string {
  const litt = (vehicle.litt ?? "").trim();
  const number = (vehicle.number ?? "").trim();
  const digits = number.replace(/\D/g, "");
  if (!litt || (digits.length !== 11 && digits.length !== 12)) return `${litt} ${number}`.trim();
  const running = /^[567]/.test(digits) ? 3 : 4;
  return `${litt} ${digits.slice(11 - running, 11)}`;
}
