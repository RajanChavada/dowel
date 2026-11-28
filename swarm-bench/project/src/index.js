import { parseOrders } from "./parse.js";
import { priceOrders } from "./price.js";
import { renderReport } from "./report.js";

/** Invoice report for an orders CSV. Do not change this file. */
export function run(csvText) {
  return renderReport(priceOrders(parseOrders(csvText)));
}
