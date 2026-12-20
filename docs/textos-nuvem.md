# Textos da nuvem (rascunho)

Textos das telas de conta, envio, compartilhamento, fila e erros. Status: rascunho para revisão do Paul. Nada aqui está
no app ainda.

Regras de uso:

- Termos fixos: "conta", "nuvem", "envio" (o que sobe), "Meus envios", "Fila de envio", "compartilhar", "link".
- Os textos entre chaves (`{nome}`, `{e-mail}`) são preenchidos pelo app.
- Textos marcados com (2a), (2b) ou (3) só entram quando a fase correspondente do plano for mergeada.
- O aviso de retenção (12 meses) só vai ao ar depois que o cron da fase 2a existir.

| Chave | Texto para |
|---|---|
| entrar.titulo | Entrar para guardar na nuvem |
| entrar.explica | Com conta, você guarda suas gravações e compartilha o que quiser. Sem conta, o app funciona como sempre, e tudo fica só neste aparelho. |
| entrar.email.rotulo | Seu e-mail |
| entrar.email.enviar | Enviar código |
| entrar.codigo.titulo | Digite o código |
| entrar.codigo.explica | Enviamos um código para {e-mail}. Se não chegar, confira a caixa de spam. |
| entrar.codigo.errado | Código incorreto. Confira os números e tente de novo. |
| entrar.codigo.reenviar | Reenviar código |
| entrar.codigo.reenviado | Código enviado de novo. Use sempre o último que chegou. |
| entrar.sucesso | Você entrou. Seus envios aparecem em Meus envios. |
| sair | Sair da conta |
| consentimento.titulo | Antes de enviar |
| consentimento.finalidade | O que você enviar fica guardado na sua conta, para rever e compartilhar por link. Só sobe o que você mandar. |
| consentimento.vin.rotulo | Incluir o VIN (número do chassi) |
| consentimento.vin.ajuda | Identifica o seu carro. |
| consentimento.gps.rotulo | Incluir a localização (GPS) |
| consentimento.gps.ajuda | Mostra por onde você passou. |
| consentimento.mudar | Os dois vêm desligados e, assim, não saem do aparelho. Você muda quando quiser. |
| consentimento.retencao (2a) | Envios sem acesso por 12 meses são apagados. Você pode apagar tudo antes, em Minha conta. |
| consentimento.aceitar | Aceitar e continuar |
| consentimento.agora_nao | Agora não |
| consentimento.sem_aceitar | Sem aceitar, você ainda pode ver, baixar e apagar seus dados. |
| consentimento.pendente | Para enviar à nuvem, falta aceitar o termo. Botão: "Ver o termo". |
| enviar.botao | Enviar para a nuvem |
| enviar.titulo | Enviar {nome} |
| enviar.explica | Uma cópia vai para a nuvem. O original continua neste aparelho. |
| enviar.tipo.log | Log de comunicação |
| enviar.tipo.trip | Viagem gravada |
| enviar.tipo.report | Relatório |
| enviar.limite.log | O log pode ter até 2.000 linhas. |
| enviar.limite.item | Este envio passa de 20 MB, o limite por item. Ele não pode ser enviado. |
| enviar.limite.conta | Você chegou ao limite da conta (200 envios ou 100 MB). Apague um envio antes de enviar outro. |
| enviar.muitos | Você enviou muitas coisas em pouco tempo. Espere um minuto e tente de novo. |
| enviado | Enviado. Você encontra em Meus envios. |
| meus.titulo | Meus envios |
| meus.vazio | Nenhum envio ainda. Em Viagens, abra uma viagem gravada e toque em "Enviar para a nuvem". Botão: "Ir para Viagens". |
| meus.status.enviado | Na nuvem |
| meus.status.fila | Aguardando envio |
| meus.status.erro | Não enviado |
| meus.compartilhar | Compartilhar |
| meus.apagar | Apagar envio |
| meus.apagar.confirma | Apagar {nome} da nuvem? Os links dele param de funcionar. Isso não pode ser desfeito. A cópia neste aparelho continua aqui. |
| meus.apagar.feito | Envio apagado da nuvem. |
| compartilhar.titulo | Compartilhar {nome} |
| compartilhar.validade | Link válido por |
| compartilhar.validade.1 | 1 dia |
| compartilhar.validade.7 | 7 dias |
| compartilhar.validade.30 | 30 dias |
| compartilhar.vin.rotulo | Mostrar o VIN no link |
| compartilhar.gps.rotulo | Mostrar a localização no link |
| compartilhar.escondidos | Por padrão, o VIN e a localização ficam escondidos no link. |
| compartilhar.criar | Criar link |
| compartilhar.copiar | Copiar link |
| compartilhar.aviso | Copie o link agora. Ele aparece só uma vez. Quem tiver o link vê o envio até a data escolhida ou até você revogar. |
| compartilhar.revogar | Revogar link |
| compartilhar.revogar.confirma | Revogar este link? Quem tiver o endereço não consegue mais abrir o envio. |
| compartilhar.revogar.feito | Link revogado. Ele não abre mais. |
| link.invalido.titulo | Este link não está disponível |
| link.invalido.texto | Ele pode ter vencido, ter sido revogado ou estar digitado errado. Peça um link novo para quem enviou. |
| link.carregando | Abrindo o envio |
| link.rodape | Esta página não aparece em buscadores. VIN e localização ficam escondidos, a não ser que quem enviou tenha liberado. |
| fila.titulo | Fila de envio |
| fila.vazia | A fila só aparece quando há algo esperando. |
| fila.aguardando | Aguardando conexão. Vai ser enviado quando o aparelho voltar a ficar online. |
| fila.tentando | Enviando |
| fila.proxima | Nova tentativa em {tempo}. |
| fila.falhou | Não foi possível enviar este item. Toque em "Tentar de novo" ou apague o envio. |
| fila.tentar | Tentar de novo |
| fila.recusado | O servidor recusou este item (tamanho ou formato). Não vamos tentar de novo sozinhos. Apague o envio e gere outro. |
| offline.banner | Sem conexão. Suas gravações continuam salvas neste aparelho. |
| offline.fila | Os envios ficam na fila e saem quando a conexão voltar. |
| erro.rede | Não conseguimos falar com o servidor. Verifique a conexão e tente de novo. |
| erro.sessao | Sua sessão venceu. Entre de novo para continuar enviando. |
| erro.servidor | Algo deu errado do nosso lado. Tente de novo daqui a pouco. |
| erro.limite_pedidos | Muitas ações seguidas. Espere um minuto. |
| baixar.titulo | Baixar meus dados |
| baixar.explica | O arquivo traz tudo que guardamos da sua conta: envios, consentimentos e links. |
| baixar.botao | Baixar arquivo |
| apagar.titulo | Apagar minha conta e meus dados |
| apagar.explica | Apagamos da nuvem seus envios, seus links, seu consentimento e os dados da sua conta no app, e você sai. O seu e-mail de login pode continuar guardado no serviço de autenticação (Neon Auth). Isso não pode ser desfeito. As gravações deste aparelho continuam aqui. |
| apagar.botao | Apagar conta e dados |
| apagar.cancelar | Manter minha conta |
| apagar.feito | Seus dados foram apagados da nuvem e você saiu da conta. Os arquivos deste aparelho continuam aqui. |
| local.exportar (2b) | Exportar gravações |
| local.importar (2b) | Importar gravações |
| local.mudou_endereco (3) | Este endereço não guarda sua conta nem seus envios. Eles ficam no endereço principal: {endereço}. Para levar suas gravações daqui, use Exportar gravações. |
