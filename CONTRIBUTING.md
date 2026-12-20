# Como contribuir

Obrigado pelo interesse! Este é um scanner OBD-II que roda no navegador. Contribuições de todo tamanho são bem-vindas: código, perfis de carros, textos explicativos, testes no seu carro, traduções e relatos de bug.

> **English speakers:** contributions are welcome too. The app and its texts are in Brazilian Portuguese, but issues and pull requests can be written in English. Look for issues labeled `good first issue` or `hacktoberfest`.

## Rodar o app em 1 minuto

O front não tem build nem framework: é HTML, CSS e JavaScript puro, com uma única biblioteca copiada para o repositório (driver.js, ver [Estilo](#estilo)). Só a pasta `api/`, da conta opcional, tem `package.json`.

```bash
git clone https://github.com/paulpessoa/elm327-scanner.git
cd elm327-scanner
python3 -m http.server 8000      # ou: npx serve .
```

Abra `http://localhost:8000` no **Chrome** ou no **Edge** e toque em **Modo demonstração**. Ele simula um adaptador ELM327 ligado a um motor virtual, então dá para trabalhar em quase tudo sem carro e sem adaptador.

O Bluetooth só funciona em `localhost` ou HTTPS, e não funciona dentro de iframe.

## Conta e nuvem (opcional)

A conta é opcional. Sem ela o app é local, como sempre foi, e você não precisa mexer nisso para contribuir. Para trabalhar na tela da conta ou na API sem Vercel e sem Neon:

```bash
node scripts/dev.mjs --stub    # http://localhost:3000, qualquer e-mail, código 000000
```

Os dados ficam em memória e somem ao reiniciar. `node scripts/dev.mjs` sem `--stub` roda sem login, como no GitHub Pages. A nuvem real está no ar em https://elm327-pi.vercel.app: o roteiro usado para provisionar está em `docs/fase0.md` e o contrato HTTP em `docs/api.md`.

## Por onde começar

- Issues com **`good first issue`** são pequenas e bem explicadas.
- Issues com **`hacktoberfest`** estão abertas para o Hacktoberfest.
- Comente na issue antes de começar, para ninguém fazer a mesma coisa em dobro. Se ninguém respondeu em 2 dias, pode começar.
- Tem um carro e um adaptador ELM327? Testar no seu carro e contar o que aconteceu (aba **Log** → copiar) já é uma contribuição valiosa: abra uma issue com o modelo "Meu carro".

## Como o código está organizado

Cada arquivo em `js/` cuida de uma parte (a tabela completa está no [README](README.pt-BR.md#arquivos)). Os scripts são carregados em ordem pelo `index.html` e compartilham o escopo global, sem módulos. `js/cloud.js` (fila de envio e login por código) e `js/account.js` (telas Minha conta, envio e links) cuidam da conta; `api/` é a API dela.

Pontos importantes antes de mexer:

- **`js/engine.js`** tem o único laço que conversa com o adaptador. As telas pedem sensores com `need(nome, chaves)` e liberam com `release(nome)`. Não mande comandos ao ELM por fora dele, a não ser em ações do usuário (botões), e sempre por `cmd()`, que coloca os comandos em fila.
- **O ELM327 processa um comando por vez.** Dois fluxos de comandos ao mesmo tempo (por exemplo, duas detecções de protocolo) funcionam no modo demonstração, que responde em ~50 ms, mas quebram no carro, onde a busca do protocolo leva segundos. Se a sua mudança manda comandos, pense no que acontece se o carro demorar.
- **`js/config.js`** valida tudo que vem do armazenamento ou de um backup. Campo novo na configuração precisa ser incluído em `defaultCfg()` e em `sanitizeCfg()`.
- **Segurança:** a página tem CSP com `script-src 'self'`. Nada de script inline, `eval` ou bibliotecas de CDN. Todo texto que vem do usuário passa por `esc()` antes de ir para `innerHTML`.
- **Service worker:** se você adicionar um arquivo novo, inclua na lista `FILES` do `sw.js`. A cada mudança publicada em arquivo do app (HTML, CSS ou JS), aumente o número em `CACHE` e, junto, o `?v=` do CSS e dos scripts em `index.html`, `share.html` e `privacidade.html`: os dois têm sempre o mesmo número (o `test/pages.test.js` cobra isso). Sem o `?v`, quem já usa o app pode receber o HTML novo com CSS e JS antigos do cache do navegador. Em `FILES` os nomes ficam sem `?v`.
- **Nuvem:** o que sai do aparelho passa pela fila de `js/cloud.js` e só com o consentimento do termo (GPS e VIN vêm desmarcados). Se a sua mudança envia dado novo ao servidor, atualize `docs/api.md` no mesmo PR.

## Estilo

- Siga o jeito do código ao redor: funções curtas, nomes curtos, comentários em português explicando o **porquê**.
- Textos da interface em português do Brasil, simples, para quem não é mecânico.
- Sem dependências novas no front. Se achar que precisa de uma, abra uma issue antes; na `api/`, a mesma regra vale para o `package.json`.
- Única exceção, aprovada pelo mantenedor: [driver.js](https://github.com/nilbuild/driver.js) 1.14.0 (MIT), que desenha o guia do primeiro acesso (`js/guide.js`). Os arquivos `driver.js.iife.js`, `driver.css` e `LICENSE` são cópias sem alteração do pacote `driver.js` do npm, em `vendor/driver/` (nada de CDN, a CSP continua igual). Não edite: o visual é ajustado no `app.css`. Para atualizar, rode `npm pack driver.js@X` numa pasta vazia fora do repositório, confira que o arquivo não usa `eval`, `new Function` nem cria `<script>`, copie os três arquivos e mude a versão aqui.
- Teste no celular (ou no modo de dispositivo do DevTools): em pé e deitado.

## Enviando um pull request

1. Faça um fork e crie uma branch a partir de `main`.
2. Faça a mudança, teste no modo demonstração e rode `node --test`. Se puder, teste no carro.
3. Abra o PR explicando **o que** mudou, **por que** e **como testou**. Prints ajudam muito em mudanças visuais.
4. Um PR por assunto. PRs pequenos são revisados mais rápido.

PRs de spam (mudar só espaços, traduzir o README sem pedido, renomear coisas sem motivo) serão fechados e marcados como `invalid`.

## Segurança do carro

O app só **lê** dados pelo OBD-II genérico. A única escrita é apagar códigos de falha (`04`), sempre com confirmação. PRs que adicionem escrita na central, codificação ou qualquer comando específico de montadora não serão aceitos.

## Código de conduta

Ao participar, você concorda com o [Código de Conduta](CODE_OF_CONDUCT.md).
