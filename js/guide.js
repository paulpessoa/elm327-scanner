/* ============ Guia do primeiro acesso (driver.js, em vendor/driver) ============ */
// Aponta só para o que está sempre na tela (botão do topo e barra de baixo): não troca de aba no meio.
// Os textos vão para innerHTML dentro da biblioteca: só texto fixo, nunca dado do usuário.
(() => {
  let tour = null;
  // "busy" é o estado "Conectando…", que vem antes de existir link (lista de Bluetooth aberta)
  const blocked = () => link || $('dot').classList.contains('busy') || document.querySelector('dialog[open]') || document.fullscreenElement;
  const step = (element, side, align, title, description) => ({ element, popover: { side, align, title, description } });
  const nav = id => '.bnav [data-go="' + id + '"]';

  function steps(){
    const account = typeof cloud !== 'undefined' && cloud.state().available;
    const live = !$('liveBar').hidden;
    return [
      step('#btnConn', 'bottom', 'end', 'Comece aqui', 'Encaixe o adaptador, ligue a chave e toque em <b>Conectar</b>. Sem carro, toque em <b>Testar sem carro</b>.'),
      step(nav('painel'), 'top', 'start', 'Painel', 'Os números do carro agora.'),
      step(nav('viagens'), 'top', 'start', 'Viagens', 'Distância, consumo e como foi o pé.'),
      step(nav('falhas'), 'top', 'center', 'Falhas', 'Luz de injeção acesa? Veja o motivo aqui.'),
      ...(live ? [step('#liveBtn', 'bottom', 'start', 'Ao vivo', 'Liga o envio da viagem para a sua conta, em tempo real.')] : []),
      step(nav('ajustes'), 'top', 'end', 'Ajustes', account ? 'Conta, <b>Conectar agente</b>, alertas e backup.' : 'Alertas, backup e este guia.')
    ];
  }

  function start(){
    if (tour || blocked() || !window.driver) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    tour = window.driver.js.driver({
      steps: steps(), popoverClass: 'guide', animate: !still, smoothScroll: false, disableActiveInteraction: true,
      overlayColor: '#05080b', overlayOpacity: .75, stagePadding: 2, stageRadius: 10,
      overlayClickBehavior: () => {},   // um toque fora não descarta o guia: para sair há "Pular" e Esc
      showProgress: true, progressText: '{{current}} de {{total}}', nextBtnText: 'Próximo', prevBtnText: 'Voltar', doneBtnText: 'Entendi',
      // "Pular" por extenso no rodapé, no lugar do × em inglês
      onPopoverRender: p => {
        p.closeButton.textContent = 'Pular';
        p.closeButton.setAttribute('aria-label', 'Pular o guia');
        p.footer.prepend(p.closeButton);
      },
      // Terminar, pular ou Esc: não abre de novo sozinho
      onDestroyed: () => { tour = null; cfg.guide = true; saveCfg(); }
    });
    tour.drive();
  }

  $('btnGuide').onclick = () => {
    $('guideMsg').textContent = link || $('dot').classList.contains('busy') ? 'Desconecte para ver o guia.' : '';
    start();
  };
  // Voltar do navegador troca de tela: o guia sai do caminho
  addEventListener('tab', () => tour?.destroy());
  addEventListener('connected', () => tour?.destroy());

  async function firstRun(){
    if (cfg.guide) return;
    // Espera a nuvem responder para saber se fala da conta, sem prender o guia numa rede lenta
    if (typeof cloud !== 'undefined') await Promise.race([cloud.ready, new Promise(r => setTimeout(r, 2500))]);
    // Quem abriu direto outra tela (link, #conta) está fazendo outra coisa: fica para a próxima
    if (!cfg.guide && tabOpen('painel')) start();
  }
  firstRun();
})();
