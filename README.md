<img src="assets/icon.svg" width="64" height="64" alt="">

# Dolphin

Dolphin é uma extensão do Pi para trabalhar com agentes que têm memória, objetivos e compromissos próprios. Inspirado no Voluntas.

## Instalação

A extensão é um [Pi Package](https://docs.pi.dev/latest/packages), testado com Pi 1.5.2 e Node.js 22.19+. Instale a versão estável com:

```sh
pi install git:github.com/douglaschalegre/dolphin@v0.1.0
```

Em um checkout local para desenvolvimento, use `pi -e ./extensions/dolphin.ts`. Não há conta, servidor, banco ou chave Hindsight embutidos no pacote. A instalação não envia dados ao Hindsight. Só os comandos explícitos de criação de agente e as sessões com um agente selecionado usam a conexão.

## Configurar Hindsight uma vez

1. Escolha [Hindsight Cloud](https://docs.hindsight.ai/cloud/getting-started/) ou [uma instância própria](https://hindsight.ai/oss/). Use uma chave autorizada a criar bancos e atualizar a configuração desses bancos. Se o servidor autenticar, disponibilize a chave no ambiente do Pi.
2. No Pi, abra `/agents` → **Conectar Hindsight**, ou rode `/agents connect`. Informe a URL (vazio = Hindsight Cloud) e somente o **nome** da variável da chave, nunca o valor. A extensão guarda essa conexão no diretório de configuração do Pi, fora do projeto.
3. Escolha **Criar agente**. Informe só o ID do agente. A extensão cria um banco próprio e desativa a consolidação automática **nesse banco novo**, para usar só a compactação do Pi. Se o provisionamento falhar, repita a criação com o mesmo ID para tentar novamente no mesmo banco.

A conexão salva vale para agentes novos. Alterá-la não troca os bancos de perfis existentes. Cada agente tem seu próprio banco, mas os novos perfis reutilizam a mesma credencial da conexão: isso separa a memória, não as permissões da chave. A extensão não gera chaves por banco.

No terminal interativo do Pi, `/agents` abre o menu para **criar, escolher ou remover** agentes, além de configurar a conexão. O rodapé mostra `Dolphin: <id>` ou `Dolphin: sem agente` mesmo com o drawer fechado.

Ativar um agente abre uma sessão nova. A sessão fica vinculada ao perfil; ao reabri-la, o Pi usa esse mesmo agente. Remover um perfil pede confirmação e não apaga o banco Hindsight nem as sessões anteriores. O perfil seleciona a memória, mas não muda as permissões do shell do Pi.

Atalhos: `/agents connect`, `/agents create`, `/agents list`, `/agents use <id>` e `/agents remove <id>`.

No terminal do Pi:

```text
/belief O conteúdo do arquivo deve ser exatamente 42, sem quebra de linha.
/desire Crie exemplo.txt respeitando o belief e confirme lendo o arquivo.
/intention Leia exemplo.txt novamente e confira o conteúdo.
/dolphin status
/dolphin drawer
/dolphin stop
/dolphin run
```

O Pi executa as ações no diretório em que foi iniciado. Uma instalação com `pi install` disponibiliza a extensão sem depender da localização de um checkout; `pi -e` carrega a extensão só naquela execução.

## O que a prova de conceito implementa

[extensions/dolphin.ts](extensions/dolphin.ts) mantém o estado da sessão e usa [o cliente HTTP Hindsight](lib/hindsight.ts) para a memória de longo prazo. Cada agente tem um ID e um banco Hindsight distinto. O cadastro é global à instalação do Pi, mas a seleção é vinculada à sessão. Uma sessão nova sem agente selecionado não usa nenhum banco.

| Comando | Comportamento |
| --- | --- |
| `/agents` | Abre o menu de perfis. |
| `/belief <texto>` | Adota uma belief na sessão e a enfileira para a próxima compactação. Não chama o modelo nem grava no Hindsight na hora. |
| `/desire <texto>` | Adiciona um objetivo pendente. Quando o Pi está livre e não está pausado, inicia o trabalho. |
| `/intention <texto>` | Adiciona um compromisso de ação. Pode existir sem um desire e também inicia trabalho quando o Pi está livre. |
| `/dolphin status` | Mostra um resumo legível com estado, beliefs, desires, intentions e observations, incluindo avaliações, sem JSON e sem chamar o modelo. |
| `/dolphin drawer` | Abre ou fecha um drawer à direita com beliefs, desires e intentions em tempo real, sem capturar o teclado. Atalho: `Ctrl+Alt+B`. Disponível apenas no terminal interativo. |
| `/dolphin stop` | Cancela a execução atual e pausa a continuação automática, preservando os itens. |
| `/dolphin run` | Retoma o trabalho pendente após uma pausa. |

No terminal interativo, o ID da intenção ativa (ou da primeira pendente, para intenções manuais), como `i2`, aparece ao lado de `Working…` no indicador de trabalho do Pi. Ao pausar ou concluir o trabalho, o texto padrão é restaurado. Uma linha abaixo do editor e acima do rodapé com o modelo selecionado mostra apenas os desires pendentes, separados por `·`, sem cabeçalho extra. Desires já ligados a uma intenção e itens encerrados ficam fora dessa linha. Sem desires a exibir, ela desaparece. Com o drawer fechado, beliefs e o estado completo, incluindo itens encerrados, aparecem com `/dolphin status`; não há relatório automático ao fim de cada execução.

O drawer é opcional e começa fechado. `Ctrl+Alt+B` ou `/dolphin drawer` alterna sua visibilidade sem iniciar chamadas ao modelo ou pausar o agente. No modo fullscreen, ele reserva uma coluna de 30 caracteres à direita e ocupa toda a altura. O chat, o editor e o rodapé são renderizados no espaço restante, sem sobreposição. Usa o fundo padrão do terminal, sem moldura de caracteres, e mostra IDs e texto dos desires e intentions, incluindo os itens concluídos. O status é indicado por um ponto colorido: cinza para pending, destaque do tema para ongoing, verde para achieved e vermelho para failed. Uma legenda permanece no rodapé do drawer, mesmo quando a lista é cortada. Ao fechar, a largura original é restaurada. No modo regular, o comando informa que é necessário iniciar com `--tui-mode fullscreen`. Abaixo de 90 colunas, a coluna lateral fica oculta e o chat recupera a largura total até o terminal aumentar. Listas maiores que a altura disponível são cortadas com uma indicação para consultar `/dolphin status`. Recarregar, trocar de sessão ou navegar na árvore fecha o drawer. A integração foi verificada no Pi 1.5.2. Como essa versão não expõe um getter público para o layout atual, a extensão lê a referência interna com uma checagem de compatibilidade; em um runtime incompatível ela não abre o drawer nem altera o layout.

É possível usar os três comandos de adição durante uma execução. A lista visual é atualizada imediatamente, e uma mensagem de steering informa a alteração ao loop existente. O modelo recebe o estado atualizado na próxima chamada. A ferramenta que já está executando continua até terminar. Decisões do agente produzidas antes de uma atualização do usuário são rejeitadas para que o modelo reavalie o estado.

Quando um desire exige trabalho, o modelo adota uma intenção ligada a ele com `dolphin_intend`. A partir dessa adoção, o desire sai da lista visual de Desires e aparece por meio da intenção em Intentions; seu registro interno permanece para avaliação do objetivo. Intenções adicionadas pelo usuário são compromissos independentes. O modelo executa as ações com as ferramentas normais do Pi e avalia cada item pelo ID com `dolphin_evaluate`. Concluir uma intenção não conclui seu desire automaticamente. A avaliação explícita do desire encerra as intenções ligadas a ele que ainda estavam pendentes, sem alterar as intenções independentes do usuário.

O Dolphin usa beliefs declaradas pelo usuário e observações consolidadas recuperadas do Hindsight. As saídas de ferramentas continuam em `observations`, separadas de beliefs (até seis trechos de 500 caracteres). O uso do agente por si só não grava a conversa inteira nem define uma função automaticamente no Hindsight. O histórico, os arquivos e as saídas brutas não são enviados para ingestão automática. Para permitir que o agente selecione evidências curtas adicionais explicitamente, habilite `DOLPHIN_HINDSIGHT_LEARN=1` (ferramenta `dolphin_learn`).

Enquanto existirem desires ou intentions pendentes, a extensão solicita continuação ao loop nativo. Sem trabalho pendente, ela aguarda novas entradas e não faz chamadas periódicas ao modelo. Após duas avaliações negativas, um item termina como `failed`; outros itens podem continuar. Um limite de 20 turnos por execução pausa o Dolphin e preserva o trabalho pendente. Comandos de atualização durante a execução não reiniciam esse limite.

Escape também pausa a continuação quando há trabalho pendente pendente. Adicionar itens durante uma pausa atualiza o estado, mas não retoma a execução até `/dolphin run`. Cancelar não desfaz alterações já realizadas nas ferramentas.

Para preparar vários itens antes de começar, use `/dolphin stop`, adicione os beliefs, desires e intentions, e execute `/dolphin run`.

### Compactação e memória

- Em `session_before_compact` (manual, limite ou overflow), a extensão envia evidências pendentes com `retain`, dispara `consolidate` e espera até oito segundos no total. O Pi continua fazendo o resumo nativo. Em caso de falha ou demora, a fila continua pendente no histórico da sessão e é retomada na próxima compactação. Com `--no-session`, não conte com retomada após sair.
- Em uma chamada ao modelo, o recall envia ao Hindsight uma **consulta curta**, formada pelo pedido atual e objetivos pendentes, e pede somente observações consolidadas. Use um endpoint que tu confia para esses dados. O trace local registra os textos realmente usados e os IDs das referências, sem copiar documentos inteiros. Sem agente selecionado, o loop roda sem memória de beliefs.
- Bancos SQLite legados ficam intocados e ignorados pelo Git. Não são lidos pela extensão nem migrados automaticamente. Reintroduza manualmente só as crenças que queira levar ao novo banco.
- Desires e intentions continuam no estado da sessão. Não há mudança no núcleo do Pi nem dependência de Python.

## Verificar

Com a instalação gerenciada do Pi disponível:

```sh
node --test scripts/test-dolphin.mjs
```

Os testes carregam o arquivo real da extensão, usam o provedor simulado do Pi e executam as ferramentas reais de leitura e escrita em diretórios temporários. A rede fica bloqueada. Também são verificados o atalho do drawer, as áreas separadas de chat e painel usando o compositor real do Pi, a borda direita do editor, o foco, atualizações durante execução e avaliação, redimensionamento e restauração do layout ao fechar ou recarregar. O Hindsight é simulado: os testes verificam a compactação nativa, isolamento de bancos, revisão com trace histórico e recuperação de falhas sem reter a mesma evidência de novo. Também são verificados comandos durante uma ferramenta em execução, estado atualizado na decisão seguinte, rejeição de decisões anteriores a uma atualização, conteúdo do widget, múltiplos itens, avaliações, limites, lotes mistos, cancelamento e retomada.

Para uma instalação npm em outro local, defina `PI_NODE_MODULES` para o diretório `node_modules` que contém os pacotes do Pi. Não há dependências novas no projeto.
