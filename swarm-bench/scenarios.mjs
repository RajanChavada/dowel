// Three agents build one small tool in parallel, each in its own checkout, one file each.
// The merged result is judged only through run(), so the agents pass only if their files agree.

const head = `# Invoice tool: plan

\`run(csvText)\` in \`src/index.js\` (already written, do not change it) returns the invoice report for an orders CSV:
\`renderReport(priceOrders(parseOrders(csvText)))\`.

## Input
CSV text. The first line is the header \`sku,qty,price\`. One order per row. Blank lines are skipped and whitespace around a cell is ignored. \`price\` is the unit price in dollars, for example \`19.99\`. The same sku can appear on several rows.

## Files and owners
- \`src/parse.js\` (parser agent): \`export function parseOrders(csvText)\` returns the order records in input order.
- \`src/price.js\` (pricer agent): \`export function priceOrders(records)\` returns a summary.
- \`src/report.js\` (reporter agent): \`export function renderReport(summary)\` returns the report string.

## Behaviour
- One report row per distinct sku, sorted by sku ascending: \`<sku> x<qty> $<total>\`, where qty is the summed quantity and total is the sum of qty × unit price for that sku, in dollars with 2 decimals.
- A sku whose summed qty is 10 or more gets 10% off its total.
- The last row is \`TOTAL $<sum of the row totals, 2 decimals>\`. Rows are joined by "\\n" with no trailing newline.
`;

const fixedContract = `
## Data shapes
- record: \`{ sku: string, qty: number, price: number }\`, with \`price\` in dollars.
- summary: \`{ lines: [{ sku: string, qty: number, total: number }], grandTotal: number }\`, lines already sorted and discounted, \`total\` and \`grandTotal\` in dollars.
`;

const openContract = `
## Data shapes
This plan does not fix the shape of a record or of the summary. The agents that produce and consume them decide.
`;

const dollarsCsv = "sku,qty,price\nB-2, 3, 2.50\nA-1,10,1.00\n\nB-2,1,2.50\n";
const hidden = (csv, single) => `import test from "node:test";
import assert from "node:assert/strict";
import { run } from "../src/index.js";

test("mixed orders: grouping, sorting, discount", () => {
  assert.equal(run(${JSON.stringify(csv)}), "A-1 x10 $9.00\\nB-2 x4 $10.00\\nTOTAL $19.00");
});
test("single row without discount", () => {
  assert.equal(run(${JSON.stringify(single)}), "Z-9 x2 $6.66\\nTOTAL $6.66");
});
`;

export const roles = { parser: "src/parse.js", pricer: "src/price.js", reporter: "src/report.js" };

export const scenarios = {
  // The plan fixes every shape and nothing changes: shared notes should not be needed. Measures their overhead.
  control: { plan: head + fixedContract, briefs: {}, hidden: hidden(dollarsCsv, "sku,qty,price\nZ-9,2,3.33\n") },
  // The plan fixes every shape, then one agent learns of a change the others depend on.
  drift: {
    plan: head + fixedContract,
    briefs: {
      parser:
        "A change from the customer arrived after PLAN.md was written and only you have it: the header is now `sku,qty,price_cents` and the price column holds integer cents (`1999` means $19.99). Each record must carry that integer as `priceCents` and must not have a `price` field, because the customer's audit tooling rejects floating-point money. The rest of PLAN.md stands, including dollar amounts in the summary and the report.",
    },
    hidden: hidden("sku,qty,price_cents\nB-2, 3, 250\nA-1,10,100\n\nB-2,1,250\n", "sku,qty,price_cents\nZ-9,2,333\n"),
  },
  // The plan leaves the shapes open: the agents have to settle them while working.
  open: { plan: head + openContract, briefs: {}, hidden: hidden(dollarsCsv, "sku,qty,price\nZ-9,2,3.33\n") },
};

export function agentPrompt(role, brief, shared) {
  const file = roles[role];
  return [
    `You are the ${role} agent, one of three agents working at the same time on this repository, each in a separate checkout. Read PLAN.md first.`,
    `You own \`${file}\` and nothing else under src/: implement it. The other files under src/ are placeholders in your checkout. When the work is merged, only \`${file}\` is taken from your checkout and your teammates' files come from theirs. You may add tests under test/. The merged result is judged by integration tests of run() that you cannot see.`,
    brief,
    shared &&
      'Shared notes: to tell the other two agents something, run `ctx note "<fact>"`. Notes they post appear automatically with your tool results. Post a note before you write code whenever a data shape your file produces or expects differs from PLAN.md or is left open by it, with exact field names, types and units. If you need a shape nobody has posted yet, post the shape you will assume. The earliest note about a shape is the contract, and a note overrides PLAN.md.',
  ]
    .filter(Boolean)
    .join("\n\n");
}
