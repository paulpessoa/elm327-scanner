// Escritas do webhook de pagamento no banco, como a role app_billing (DATABASE_URL_BILLING), pelas funções
// app.ai_bind, app.ai_grant e app.ai_revoke (db/003_ai.sql). O pacote do Neon só é carregado no primeiro uso.

/** @param {{url?: string, sql?: Function}} opts `sql` é injetável para os testes, como no neon-store. */
export function createBillingStore({ url, sql: injected }) {
  let client = injected ? Promise.resolve(injected) : null;
  const db = () => (client ??= import('@neondatabase/serverless')
    .then(({ neon }) => neon(url))
    .catch(e => { client = null; throw e; }));

  /** @returns {Promise<{user: string, subscription: string|null}|null>} */
  const find = async query => {
    const [row] = await query(await db());
    return row ? { user: row.user_id, subscription: row.subscription } : null;
  };
  const call = async query => (await query(await db()))[0].r;

  return {
    bind: (user, customer, subscription, eventId) => call(sql =>
      sql`select app.ai_bind(${user}, ${customer}, ${subscription}, ${eventId}) as r`),
    userBySubscription: subscription => find(sql =>
      sql`select user_id, subscription from app.billing_customer where subscription = ${subscription}`),
    userByCustomer: customer => find(sql =>
      sql`select user_id, subscription from app.billing_customer where customer = ${customer}`),
    grant: ({ user, validUntil, questions, subscription, eventId }) => call(sql =>
      sql`select app.ai_grant(${user}, 'mecanico', 'active', ${validUntil.toISOString()}::timestamptz,
        ${questions}::int, 'gateway', ${subscription}, ${eventId}) as r`),
    revoke: ({ user, subscription, status, until, eventId }) => call(sql =>
      sql`select app.ai_revoke(${user}, ${subscription}, ${status},
        ${until ? until.toISOString() : null}::timestamptz, ${eventId}) as r`),
  };
}
