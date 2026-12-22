// Landing /scanner-obd2/: todo o texto já está no HTML. Aqui só há duas coisas opcionais:
// 1) o painel "acorda" quando entra na tela (luzes acendem, ponteiro varre e volta para a marcha lenta);
// 2) no celular, o CTA fixo some enquanto os botões do herói ou do final estão visíveis.
(() => {
  if (!('IntersectionObserver' in window)) return;

  const cluster = document.getElementById('cluster');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (cluster && !still){
    const r = cluster.getBoundingClientRect();
    // Só "desliga" o painel se ele ainda não está na tela; assim nunca pisca apagado diante de quem já vê
    if (r.top > innerHeight){
      cluster.classList.add('asleep');
      const io = new IntersectionObserver(es => {
        if (!es.some(e => e.isIntersecting)) return;
        io.disconnect();
        cluster.classList.remove('asleep');
        cluster.classList.add('wake');
      }, { threshold: 0.45 });
      io.observe(cluster);
    }
  }

  const sticky = document.getElementById('sticky');
  const ctas = document.querySelectorAll('#heroCtas, .final .ctas');
  if (sticky && ctas.length){
    const seen = new Set();
    const ctaWatch = new IntersectionObserver(es => {
      for (const e of es) e.isIntersecting ? seen.add(e.target) : seen.delete(e.target);
      sticky.classList.toggle('away', seen.size > 0);
    });
    ctas.forEach(c => ctaWatch.observe(c));
  }
})();
