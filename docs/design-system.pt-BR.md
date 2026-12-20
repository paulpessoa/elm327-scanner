[English](design-system.md) | **Português**

# Design system

A interface é CSS escrito à mão em [`app.css`](../app.css) mais desenho em Canvas 2D em [`js/gauges.js`](../js/gauges.js). Não há biblioteca de componentes nem framework de CSS. O visual é um tema escuro de "painel de carro / LCD": painéis azul-ardósia, leituras em âmbar e cores de semáforo para o estado, feito para ser lido de relance com o celular no suporte.

## Cores (tokens)

Definidas como variáveis CSS em `:root` (`app.css`). O desenho em canvas repete os valores no objeto `C` de `gauges.js`.

| Token | Hex | Uso |
|---|---|---|
| `--bg` | `#1b2430` | Fundo da página, topo, diálogos. Também `theme_color` / `background_color` no manifest. |
| `--panel` | `#243140` | Cartões, blocos, botões, linhas de lista (`.tile`, `.scard`, `.mon`, `.dtc`). |
| `--panel2` | `#0f151c` | Superfícies rebaixadas: campos, mostradores, fundo do ponteiro, barra de baixo. Igual a `C.face` no canvas. |
| `--line` | `#34465a` | Bordas e divisórias. |
| `--text` | `#e9e6de` | Texto principal (branco quente). |
| `--muted` | `#93a1b1` | Texto secundário, rótulos, itens inativos da barra. |
| `--lcd` | `#ffb000` | Âmbar da marca: botão principal, aba ativa, `h3`, leituras grandes, anel de foco, código. |
| `--ok` | `#4cc38a` | Estado normal, bolinha conectada, "Tudo certo". |
| `--warn` | `#f0b429` | Atenção, borda do aviso, bolinha conectando. |
| `--bad` | `#ef5350` | Problema, alertas, bolinhas e preenchimentos de estado, borda do botão de perigo, bolinha desconectada. |
| `--bad-text` | `#ff7572` | Vermelho usado em texto: códigos de falha (`.dtc b`), texto do botão de perigo, `.c-bad`, pílulas de nível e o número do pino. Mais claro que `--bad`, que não chega a 4,5:1 de contraste sobre os painéis (comentário no `app.css`). Na impressão vira `#b3261e`. |
| `--blue` | `#5aa9e6` | Links (`button.link`), linha de velocidade no replay, pinos J1850. |
| `--gray` | `#7d8b99` | Valores não suportados (`.tile.na`), pinos de terra. |

Outras cores fixas no CSS e no canvas:

| Valor | Uso |
|---|---|
| `#1b1300` | Texto sobre âmbar (botão principal, chip selecionado). |
| `#06210f`, `#2a1d00`, `#fff` | Ícone dentro dos círculos de estado ok / atenção / grave (`.s-ok .sicon` etc.). |
| `#3a2a12` | Fundo do aviso (banner). |
| `#05080b` | Fundo do osciloscópio das sondas (`.lamwrap`). |
| `#16202b` | Segundo tom do mostrador (`C.face2`). |
| `rgba(147,161,177,.14)` | Grade dos gráficos (`C.grid`). |
| ok / warn / bad translúcidos (alfa `.13` a `.2`) | Fundo das pílulas `.lvl-*` e da `.healthbar`. |

**Paleta de destaque dos mostradores** (`ACCENTS` em `js/config.js`, escolhida pelo usuário em cada mostrador): âmbar `#ffb000`, verde `#4cc38a`, azul `#5aa9e6`, ciano `#3dd6d0`, roxo `#b48cf2`, vermelho `#ef5350`, branco `#e9e6de`.

## Tipografia

| Papel | Fonte | Observações |
|---|---|---|
| Interface e canvas | **Chakra Petch** 400 / 500 / 600 / 700 (Google Fonts), reserva `system-ui, sans-serif` | Fonte quadrada e técnica, combina com o visual de painel de instrumentos. O canvas usa a mesma pilha (`FONT` em `gauges.js`). |
| Códigos e dados crus | `ui-monospace, Menlo, Consolas, monospace` | `code`, códigos de falha (`.dtc b`), log. |
| Botões "i" | `italic 700 Georgia, serif` | O "i" clássico de informação em `.winfo`, `.tinfo`, `.sinfo`. |

Escala (rem, relativa ao padrão do navegador):

| Elemento | Tamanho |
|---|---|
| Leitura da bateria `.volt` | `clamp(3.5rem, 20vw, 6rem)`, âmbar com brilho |
| Valor do cartão do modo simples `.scard b` | 2.1rem |
| Valor do bloco ao vivo `.tile b` | 1.7rem, âmbar |
| Título do estado `.sstatus b` | 1.45rem |
| Título de subtela `.subhead h2` | 1.15rem |
| Título de seção `h2` | 1.05rem com borda embaixo |
| `h3` | 0.95rem, âmbar |
| Pequeno / ajuda `.small` | 0.85rem |
| Rótulos da barra de baixo | 0.72rem (0.8rem deitado) |

Números usam `font-variant-numeric: tabular-nums` em tudo que muda ao vivo, para os dígitos não pularem. Parágrafos com altura de linha 1.5.

## Espaçamento, raios e elevação

- **Largura:** `main` e a barra do topo vão até `820px`, com padding `12px 16px 32px`.
- **Tokens de layout:** `--top` (76 px) reserva a altura da barra fixa do topo e `--bnav` (62 px) a da barra de baixo. O espaço de rolagem do `html` usa os dois, e o padding de baixo do `body` usa o `--bnav`, para foco e âncoras não ficarem escondidos atrás das barras. Em tela baixa deitada, caem para 52 px e 46 px.
- **Ritmo:** espaços de 6, 8 e 10 px entre itens; 12 px dentro dos botões, 10 a 16 px nos cartões.
- **Grades:** blocos `repeat(auto-fill, minmax(150px, 1fr))`; ferramentas `minmax(230px, 1fr)`; painel controlado por `--cols` (padrão 2) e `--row` (padrão 80px) com `grid-auto-flow: row dense`.
- **Raios:** 7-8 px (botões mini, pílulas do replay), 10 px (botões, campos, blocos, linhas), 12 px (mostradores, cartões, healthbar), 14 px (gauge, cartões simples, botões de ferramenta), 16 px (cartão de estado, diálogo), 18 px (cantos de cima da folha), 999 px / 50% (chips, pílulas, bolinhas, amostras de cor).
- **Elevação:** superfícies planas separadas por cor e bordas de 1 px, sem sombra projetada. Brilho é usado como sinal: bolinha conectada (`0 0 8px var(--ok)`), brilho âmbar na leitura de tensão e uma sombra vermelha pulsando (`@keyframes wpulse`) no mostrador em alerta.

## Pontos de quebra e modos

| Condição | Comportamento |
|---|---|
| Padrão (mobile first) | Uma coluna, topo fixo, barra de baixo fixa (`--bnav: 62px`) e barra do topo (`--top: 76px`), respeita as áreas seguras. |
| `max-width: 420px` | Linhas de 4 números e controles segmentados caem para 2 colunas. |
| `orientation: landscape and max-height: 520px` | Modo "suporte do carro": barras mais baixas (`--bnav: 46px`, `--top: 52px`), botões menores, itens da barra com ícone e texto lado a lado, mais altura para o painel. |
| `@media print` | Troca para paleta clara (fundo branco, texto escuro, âmbar escuro `#7a5200`), esconde a moldura e imprime só o laudo da vistoria. |
| Tela cheia | Painel e osciloscópio das sondas usam a Fullscreen API (`.lamwrap:fullscreen`). |

**Modo escuro:** o app é só escuro (`color-scheme: dark` em `:root`); não há opção de tema claro. A impressão é a única versão clara.

## Ícones

- SVG embutido, viewBox 24x24, só traço (`fill: none; stroke: currentColor; stroke-width: 1.8; pontas e junções arredondadas`), desenhado em 22 px (20 px deitado). Usado na barra de baixo (mostrador, trajeto, triângulo de aviso, chave inglesa, controles deslizantes) e no botão de compartilhar.
- Caracteres Unicode para detalhes: `‹` voltar, `▾` troca de carro, `＋` adicionar ao painel, `✓` adicionado.
- Alguns emojis no texto (por exemplo, joinha em "nenhuma falha", alfinete no botão do GPS), não como ícone de interface.
- Ícone do app: `icon.svg` mais PNG 192/512 e um 512 maskable.

## Componentes principais

| Componente | Classe / elemento | Variantes e estados |
|---|---|---|
| Botão | `button` | padrão (painel), `.primary` (âmbar), `.danger` (contorno vermelho), `.mini`, `.link` (texto), `:disabled` com 40% de opacidade |
| Botão de ícone | `.ibtn` | área de toque 44x44 (38 deitado) |
| Chip / aba | `.chip` | `[aria-selected=true]` ou `[aria-pressed=true]` em âmbar, `.add` tracejado |
| Controle segmentado | `.seg button` | `[aria-pressed=true]` com borda e anel âmbar |
| Amostra de cor | `.swatches button` | redonda de 36 px, a escolhida ganha anel duplo |
| Bolinha de estado | `.dot` | vermelha (padrão), `.busy` âmbar, `.on` verde com brilho |
| Aviso | `.banner` | borda âmbar para problemas do navegador/ambiente; some quando vazio |
| Barra de saúde | `.healthbar` | fundos translúcidos `.warn`, `.bad` |
| Cartão de estado | `.sstatus` + `.sicon` | `.s-ok`, `.s-warn`, `.s-bad` (borda e círculo preenchido) |
| Cartão simples | `.scard` | número grande + unidade, pílula `.lvl`, texto de ajuda, botão "i" |
| Pílula de nível | `.lvl` | `.lvl-ok`, `.lvl-warn`, `.lvl-bad`, `.lvl-info`, `.lvl-na` |
| Bloco ao vivo | `.tile` | `.na` (cinza, não suportado), `.txt` (valor em texto), botões de info e de adicionar |
| Mostrador do painel | `.wg` + canvas | 6 tipos em `WTYPES`: `dial` (ponteiro), `arc`, `digital`, `hbar`, `vbar`, `graph`; opções de cor, tamanho (l x a), marca de pico, mín/méd/máx, janela de histórico; pulso `.alerting` |
| Linha de falha | `.dtc` | código monoespaçado em vermelho, texto simples, link de pesquisa |
| Linha de monitor | `.mon` | rótulo + valor `ok` / `warn` |
| Linha de diagnóstico | `.dg` | borda esquerda com a cor do nível |
| Diálogo / folha | `dialog`, `dialog.sheet` | diálogo central ou folha de baixo (`max-height: 85dvh`), fecha ao tocar fora |
| Barra de baixo | `.bnav` | `[aria-current=page]` em âmbar com barrinha no topo, `.badge` ponto vermelho (falha nova) |
| Cabeçalho de subtela | `.subhead` | botão voltar `‹` + título, inserido nas telas com `data-parent` |
| Lista de linhas | `.rows` + `button` | linhas de 58 px com título, subtítulo `small` em `--muted` e `›`; cada linha abre uma subtela (`data-go`). Usada em Ajustes, Viagens e Minha conta |
| Linha de viagem | `details.run` | resumo expansível com lista de números |
| Guia do primeiro acesso | `.driver-popover.guide` (driver.js) | `--panel` com borda `--line`, botões de 44 px, "Próximo" em âmbar; sem animação com `prefers-reduced-motion` |
| Controles do replay | `.rpbar`, `.rpline`, `.rpmap` | botão play, controle deslizante âmbar, linha do tempo e trajeto em canvas |

## Acessibilidade

- `lang="pt-BR"` no documento; um `h1` escondido visualmente (`.sr`) dá nome ao app.
- Foco visível: `:focus-visible` desenha um contorno âmbar de 3 px com afastamento de 2 px em botões, campos, seletores e mostradores.
- Regiões ao vivo: textos de status que mudam durante a leitura (`sStatus`, `dashInfo`, `liveInfo`, `inspStep`, `fichaStep`, mensagens de GPS e de movimento) usam `aria-live="polite"`; avisos e a barra de alerta usam `role="alert"`.
- O estado aparece em ARIA, não só na cor: `aria-current="page"` no item ativo da barra, `aria-pressed` em botões de alternar e chips, `aria-label` em botões só com ícone (compartilhar, "i", adicionar ao painel, voltar).
- O estado sempre junta cor e texto ("Tudo certo", "Atenção", "Procure um mecânico", "pronto" / "incompleto"), e os círculos de estado também mostram um símbolo.
- Áreas de toque: botões de ícone principais têm 44 px; os botões "i" pequenos aumentam a área com um `::after` de -9 px.
- Diálogos usam o `<dialog>` nativo com `aria-labelledby`.
- `prefers-reduced-motion: reduce` para o pulso da barra de alerta e do mostrador em alerta (`.alertbar`, `.wg.alerting`) e as transições das barras das sondas (`.lbar`, `.catbar`). O alerta mantém o contorno e o brilho vermelhos, então continua visível. O desenho do canvas não muda com essa regra.
- Não encontrado no código: tema claro ou de alto contraste. A impressão tem paleta clara própria.

## Voz e tom

Do `CONTRIBUTING.md` e dos textos da interface: português do Brasil, curto e simples, escrito **para quem não é mecânico**. Explica o que o valor significa e o que fazer ("Procure um mecânico", "Fique de olho na temperatura"), não afirma mais do que os dados sustentam (a vistoria diz que seus achados são "indício, não prova") e deixa os cuidados de segurança explícitos (apagar códigos pede confirmação e explica as consequências). Os comentários do código também são em português e explicam o *porquê*.
