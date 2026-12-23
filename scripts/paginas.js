// Páginas por público (uma URL por assunto). Cada entrada de PAGINAS vira <slug>/index.html.
// Depois de mudar aqui (ou a explicação dos códigos em js/health.js): node scripts/paginas.js
// O HTML gerado vai para o git: o deploy não tem build.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const BASE = 'https://elm327-pi.vercel.app';
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' https://generativelanguage.googleapis.com https://api.anthropic.com https://api.openai.com; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";

// Os mesmos textos que o app mostra, lidos de js/health.js
const health = fs.readFileSync(path.join(root, 'js/health.js'), 'utf8');
const { dtcPlain, MISFIRE } = new Function(health.slice(health.indexOf('const MISFIRE'), health.indexOf('\n}', health.indexOf('function dtcPlain')) + 2) + '\nreturn { dtcPlain, MISFIRE };')();

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const code = c => {
  const p = dtcPlain(c);
  if (!p) throw new Error('sem explicação para ' + c);
  return '<li class="' + p[1] + '"><b>' + c + '</b><span>' + esc(p[0]) + '</span></li>';
};
const sec = (cls, title, body) => '<section class="sec ' + cls + '">\n  <div class="wrap">\n    <h2>' + title + '</h2>\n' + body + '\n  </div>\n</section>';
const steps = list => '    <ol class="steps">\n' + list.map(([t, p]) => '      <li>\n        <h3>' + t + '</h3>\n        <p>' + p + '</p>\n      </li>').join('\n') + '\n    </ol>';
const facts = list => '    <ul class="compat-list">\n' + list.map(([cls, b, s]) => '      <li class="' + cls + '"><b>' + b + '</b><span>' + s + '</span></li>').join('\n') + '\n    </ul>';
const BUY = 'Não tem um? O que usamos nos testes é o <a href="https://meli.la/1EeJTqr" target="_blank" rel="noopener sponsored">mini ELM327 azul</a>. Link de indicação: o app ganha uma comissão e você não paga a mais.';
const ADAPT = 'Um ELM327 Bluetooth BLE na tomada OBD, embaixo do painel, do lado do motorista. A versão Wi-Fi não funciona. ' + BUY;
const OPEN = 'No Android pelo Chrome e no computador pelo Chrome ou Edge, sem instalar nada e sem conta. No iPhone, precisa instalar o app Bluefy.';

const PAGINAS = [
  {
    slug: 'luz-de-injecao-acesa',
    nome: 'Luz de injeção acesa',
    title: 'Luz de injeção acesa: o que pode ser e o que fazer',
    desc: 'A luz de injeção acendeu? Saiba quando parar, o que querem dizer os códigos mais comuns e como ler o do seu carro pelo celular com um adaptador ELM327.',
    og: 'scanner-obd2/img/og.jpg',
    h1: 'Luz de injeção acesa: o que pode ser?',
    lede: 'A central do motor viu algo fora do normal e gravou um código. Com um adaptador ELM327, você lê esse código pelo celular.',
    tela: 'falhas',
    cta: 'Ler o código do meu carro',
    visual: () => {
      const p = dtcPlain('P0300');
      return '<figure class="card-ex bad">\n        <b class="dtc-code">P0300</b>\n        <p class="explain-main">' + esc(p[0]) + '</p>\n        <p class="explain-more">' + esc(MISFIRE) + '</p>\n        <figcaption>Exemplo: o que o app mostra para o código P0300.</figcaption>\n      </figure>';
    },
    secoes: () => [
      sec('how', 'Posso continuar rodando?', facts([
        ['bad', 'Luz piscando', 'Pare em um lugar seguro e desligue o motor. Costuma ser falha de combustão, que pode estragar o catalisador. Chame ajuda.'],
        ['bad', 'Com sintoma', 'Perda de força, trepidação, cheiro forte, fumaça ou temperatura alta: pare em um lugar seguro e desligue o motor, mesmo com a luz fixa.'],
        ['warn', 'Luz fixa', 'Sem nenhum sintoma, leia o código logo e leve ao mecânico. O manual do seu carro tem a palavra final.']
      ])),
      sec('code', 'Códigos comuns', '    <p class="sub">São os textos que o app mostra. O código aponta onde procurar, não diz qual peça trocar.</p>\n    <ul class="codes">\n      ' + ['P0300', 'P0301', 'P0171', 'P0172', 'P0420', 'P0128', 'P0440'].map(code).join('\n      ') + '\n    </ul>'),
      sec('how', 'Como ler o código do seu carro', steps([
        ['Encaixe o adaptador', ADAPT],
        ['Abra o scanner', OPEN],
        ['Conecte e verifique', 'Com a chave na posição ON, toque em Conectar e depois em Verificar falhas.']
      ])),
      sec('code', 'Apagar a luz não conserta', '    <p class="sub">O app apaga os códigos, mas se o defeito continuar, a luz volta. Anote o código antes: apagar também zera testes internos da central, que levam alguns dias rodando para se completar.</p>')
    ],
    fim: 'Descubra o que o seu carro está dizendo.'
  },
  {
    slug: 'vistoria-carro-usado',
    nome: 'Vistoria de carro usado',
    title: 'Vistoria de carro usado com scanner OBD2 pelo celular',
    desc: 'Antes de comprar um usado, veja falhas no motor e sinais de códigos apagados há pouco. Leva uns 40 segundos, com um adaptador ELM327, e dá para imprimir o laudo.',
    og: 'vistoria-carro-usado/og.jpg',
    h1: 'Vai comprar um usado? Pergunte ao motor',
    lede: 'Em uns 40 segundos, o app lê a central do motor, mostra falhas e procura sinais de que os códigos foram apagados há pouco.',
    tela: 'vistoria',
    cta: 'Fazer a vistoria',
    visual: () => '<figure class="card-ex bad">\n        <p class="verdict"><span aria-hidden="true">✕</span> Sinais fortes de códigos apagados há pouco</p>\n        <p class="explain-more">Isso acontece ao apagar a luz de injeção com um scanner, mas também ao trocar ou desligar a bateria. Pergunte o que foi feito e, se puder, veja o carro de novo depois de alguns dias rodando.</p>\n        <figcaption>Exemplo ilustrativo de um aviso da vistoria.</figcaption>\n      </figure>',
    secoes: () => [
      sec('code', 'O que a vistoria confere', facts([
        ['info', 'Falhas', 'Luz de injeção e códigos armazenados, em observação e permanentes.'],
        ['info', 'Códigos apagados', 'Distância e partidas desde a última limpeza, e testes internos que ainda não terminaram.'],
        ['info', 'Motor ligado', 'Tensão da bateria e do alternador, temperatura do motor e mistura de combustível.'],
        ['info', 'Chassi', 'O número que a central informa, para comparar com o documento.'],
        ['warn', 'Seu carro', 'Precisa ter OBD-II (no Brasil, em geral a partir de 2010). Nem todo carro informa todos esses dados: quando falta um, o laudo mostra que o carro não informa.']
      ])),
      sec('how', 'Como fazer', steps([
        ['Leve o adaptador', ADAPT],
        ['Peça o carro frio', 'Se puder. É quando os defeitos aparecem.'],
        ['Ligue o motor, conecte e faça a vistoria', OPEN + ' Toque em Conectar e depois em Fazer vistoria. Deixe o carro parado, sem acelerar, até terminar.'],
        ['Repita com o motor quente', 'Depois de uns 10 minutos. Mistura e marcha lenta só valem assim. No fim, imprima o laudo ou salve em PDF pelo navegador.']
      ])),
      sec('code', 'O que ela não vê', '    <p class="sub">Batida, enchente, chassi remarcado, câmbio, freios, suspensão, airbag e ABS ficam de fora. O sinal de código apagado é indício, não prova. Use junto com a vistoria cautelar e um mecânico de confiança.</p>')
    ],
    fim: 'Antes de fechar negócio, ligue o motor e confira.'
  }
];

const ctas = p => '<a class="btn primary" href="../#' + p.tela + '">' + p.cta + '</a>\n      <a class="btn ghost" href="../?demo=1#' + p.tela + '">Testar sem adaptador</a>';

function render(p){
  const url = BASE + '/' + p.slug + '/';
  const outras = PAGINAS.filter(o => o !== p).map(o => '<a href="../' + o.slug + '/">' + o.nome + '</a>').join('\n      ');
  return `<!doctype html>
<!-- Gerado por scripts/paginas.js: mude lá, não aqui -->
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#0f151c">
<link rel="canonical" href="${url}">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.desc)}">
<meta property="og:type" content="website">
<meta property="og:locale" content="pt_BR">
<meta property="og:site_name" content="ELM327 Scanner">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.desc)}">
<meta property="og:image" content="${BASE}/${p.og}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<link rel="icon" href="../icon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="../scanner-obd2/landing.css">
<script src="../scanner-obd2/landing.js" defer></script>
</head>
<body>

<header class="bar">
  <a class="brand" href="../scanner-obd2/"><img src="../icon.svg" alt="" width="28" height="28"> ELM327 Scanner</a>
  <a class="bar-cta" href="../">Abrir o scanner</a>
</header>

<main>

<section class="topic">
  <div class="wrap topic-grid">
    <div>
      <h1>${p.h1}</h1>
      <p class="lede">${p.lede}</p>
      <div class="ctas" id="heroCtas">
      ${ctas(p)}
      </div>
    </div>
    ${p.visual()}
  </div>
</section>

${p.secoes().join('\n\n')}

<section class="sec final">
  <div class="wrap">
    <h2>${p.fim}</h2>
    <div class="ctas">
      ${ctas(p)}
    </div>
  </div>
</section>

</main>

<footer class="foot">
  <div class="wrap">
    <p>ELM327 Scanner. Código aberto, licença MIT.</p>
    <nav aria-label="Rodapé">
      <a href="../scanner-obd2/">Sobre o scanner</a>
      ${outras}
      <a href="../privacidade.html">Privacidade</a>
    </nav>
  </div>
</footer>

<div class="sticky" id="sticky">
  ${ctas(p)}
</div>

</body>
</html>
`;
}

module.exports = { PAGINAS, BASE, render };

if (require.main === module) for (const p of PAGINAS){
  fs.mkdirSync(path.join(root, p.slug), { recursive: true });
  fs.writeFileSync(path.join(root, p.slug, 'index.html'), render(p));
  console.log(p.slug + '/index.html');
}
