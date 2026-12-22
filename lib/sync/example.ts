/** A starting point shown in Settings: one table of customers and one of events. */
export const EXAMPLE_MAPPING = JSON.stringify({
  accounts: [{ name: "organizations", table: "public.organizations", id: "id", account: "id", created_at: "created_at", cursor: "updated_at", props: { plan: "plan" }, exclude_when: [{ column: "is_demo", op: "eq", value: true }] }],
  events: [
    { name: "activity", table: "public.activity_log", id: "id", cursor: "created_at", time: "created_at", event: { column: "action" }, account: "organization_id", user: "user_id" },
    { name: "invoices", table: "public.invoices", id: "id", cursor: "updated_at", time: "paid_at", event: "invoice_paid", account: "organization_id", where: [{ column: "status", op: "eq", value: "paid" }], revenue: { amount: "amount_cents", currency: { column: "currency" }, divide_by: 100 } },
  ],
}, null, 2);
