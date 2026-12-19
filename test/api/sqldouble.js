// Dublê do `sql` do @neondatabase/serverless: a mesma forma (tag de template + `.transaction([...])`).
// Cada consulta vira {text, params} com $1, $2...; quem executa é a função `exec` (fake ou um Postgres de verdade).
// Só funções: o node --test também executa este arquivo, por estar em test/.

export function makeSql(exec) {
  const sql = (strings, ...params) => {
    if (!Array.isArray(strings) || !('raw' in strings)) throw new Error('use sql`...` (tag de template)');
    const text = strings.reduce((acc, s, i) => acc + '$' + i + s);
    return { text, params };
  };
  sql.transaction = async queries => exec(queries);
  return sql;
}

/** `sql` falso: registra cada transação e responde com `answer(queries)` (lista de listas de linhas). */
export function fakeSql(answer = q => q.map(() => [])) {
  const log = [];
  const sql = makeSql(async queries => {
    log.push(queries);
    return answer(queries);
  });
  return { sql, log };
}

/** `sql` sobre um Postgres de verdade (pacote `pg`): uma conexão nova por transação, como no HTTP do Neon. */
export function pgSql(pg, url) {
  return makeSql(async queries => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query('begin');
      const out = [];
      for (const q of queries) out.push((await client.query(q.text, q.params)).rows);
      await client.query('commit');
      return out;
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      await client.end();
    }
  });
}
