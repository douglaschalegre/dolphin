<img src="assets/icon.svg" width="64" height="64" alt="">

# Dolphin

**Dolphin é uma extensão do [Pi](https://pi.dev/) para trabalhar com agentes que têm objetivos, compromissos e memória próprios.** Crie um perfil para o trabalho e outro para projetos pessoais. Cada perfil tem um banco no Hindsight e é selecionado numa sessão separada do Pi.

- **Memória** é o que o agente sabe sobre o projeto: por exemplo, “O Atlas usa PostgreSQL 16”.
- **Objetivo** é o resultado que você quer alcançar: “Descubra por que a suíte falha”.
- **Compromisso** é uma ação específica para executar: “Rode os testes e identifique a primeira falha”.

O Pi continua responsável pelo modelo, pelas ferramentas e pelo histórico da sessão. O Dolphin organiza o trabalho e busca fatos relevantes quando precisa deles. A seção [Arquitetura](#arquitetura) mostra onde cada parte roda e quais dados saem da sua máquina.

## Instalar

Com o Pi instalado (testado com **Pi 1.5.2**, **Node.js 22.19+**):

```sh
pi install git:github.com/douglaschalegre/dolphin
pi
```

Sem uma tag, o Pi instala a partir do branch padrão (`main`). Para buscar mudanças novas desse pacote:

```sh
pi update git:github.com/douglaschalegre/dolphin
```

Para fixar uma versão específica, escolha uma tag na [página de releases](https://github.com/douglaschalegre/dolphin/releases) e acrescente `@<tag>` ao comando de instalação. Se você já instalou com uma tag e quer passar a acompanhar o `main`, rode novamente o comando de instalação sem a tag.

Se costumava carregar a extensão com `pi -e`, abra o Pi sem esse argumento depois de instalar o pacote, para não carregar duas cópias.

## Começar em três passos

1. **Conecte o Hindsight uma vez.** Rode `/agents connect`. O Dolphin procura o serviço na porta local padrão (`127.0.0.1:8888`). Se ele estiver pronto, escolha **Usar Hindsight local detectado** sem digitar URL. Se não estiver rodando nessa porta, abra o guia oficial pelo menu, tente detectar de novo ou escolha **Usar Hindsight Cloud** / **Informar URL ou credencial**. Nada é instalado automaticamente. Para um servidor autenticado, coloque a chave no ambiente do Pi e informe **só o nome da variável** no menu (por exemplo, `HINDSIGHT_API_KEY`). A chave precisa ter permissão para criar e configurar bancos.
2. **Crie e ative um agente.** Abra `/agents` → **Criar agente**, digite um ID como `atlas` e confirme a ativação. O Dolphin cria e configura o banco; você não precisa criá-lo na mão. O rodapé mostra `Dolphin: atlas`.
3. **Dê contexto e um objetivo.** Experimente os dois comandos abaixo. O primeiro adiciona o fato sem iniciar uma chamada ao modelo. O segundo inicia o trabalho se o Pi estiver livre e o Dolphin não estiver pausado.

```text
/belief O projeto Atlas usa PostgreSQL 16.
/desire Descubra por que os testes de integração falham e resuma as evidências.
```

Use `/dolphin status` para conferir o estado. Se já houver contexto suficiente, `/compact` permite testar o mesmo ponto em que o Dolphin sincroniza a memória durante uma compactação automática.

## Comandos

| Comando | O que faz |
| --- | --- |
| `/agents` | Abre o menu para conectar o Hindsight, criar, escolher ou remover agentes. |
| `/agents connect` | Detecta o Hindsight local ou abre o assistente de conexão. Salva a conexão padrão para agentes novos, sem alterar os anteriores. |
| `/agents create` | Pede o ID e cria um banco dedicado. Se falhar, repita com o mesmo ID para tentar o mesmo banco. |
| `/agents list` | Lista os agentes disponíveis e identifica o ativo. |
| `/agents use <id>` | Abre uma sessão nova quando você troca de agente, sem levar a conversa anterior. |
| `/agents remove <id>` | Após confirmação, remove o perfil local. Não apaga o banco do Hindsight nem o histórico do Pi. |
| `/belief <fato>` | Adiciona um fato ao estado da sessão e o deixa pendente até a compactação ou o encerramento da sessão. Requer um agente conectado. |
| `/desire <objetivo>` | Registra um resultado a alcançar. O agente pode escolher e avaliar ações para chegar lá. |
| `/intention <ação>` | Registra uma ação específica para o agente executar. Não precisa estar ligada a um objetivo. |
| `/dolphin` ou `/dolphin status` | Mostra o agente, a memória usada, objetivos, compromissos e evidências da sessão. |
| `/dolphin beta` | Abre o menu de funcionalidades beta. Use **Enter** para alternar, **Ctrl+S** (ou **S**) para salvar e confirmar tudo de uma vez, e **Esc** para sair sem salvar. A escolha fica salva no Pi e vale para os agentes do Dolphin. |
| `/dolphin drawer` | Abre ou fecha o painel lateral no terminal em modo fullscreen (`pi --tui-mode fullscreen`). Atalho: `Ctrl+Alt+B`. |
| `/dolphin stop` / `/dolphin run` | Pausa o trabalho e interrompe a execução em curso / retoma o trabalho pendente. Pausar não desfaz alterações. |

`/resume` e `/compact` são comandos nativos do Pi. Ao retomar uma sessão salva, o Dolphin usa o perfil associado a ela, se ainda existir. A conversa e a memória persistida não equivalem a restaurar automaticamente a fila de trabalho: objetivos e compromissos ativos ficam no estado em execução.

## Arquitetura

![Diagrama C4 do Dolphin: o Pi executa a extensão localmente e mantém os perfis e a sessão. O Hindsight guarda um banco separado por perfil, e o Pi se comunica com o provedor de modelo.](assets/dolphin-c4.svg)

O Dolphin roda dentro do Pi, sem processo separado. Os perfis e o histórico ficam na máquina; o Hindsight mantém a memória de longo prazo. Ao montar o contexto, a extensão consulta apenas o banco do agente ativo. Antes da compactação e ao encerrar a sessão, ela envia as evidências selecionadas para consolidação.

## Memória e privacidade

- Cada agente usa um banco distinto na mesma conexão Hindsight. Isso separa os dados usados por cada perfil, **não** as permissões do shell ou da chave compartilhada.
- Na compactação ou ao encerrar a sessão normalmente, o Dolphin envia as **evidências selecionadas**, não o histórico completo da sessão. Por padrão, são os fatos de `/belief`. Ao ativar o aprendizado automático em `/dolphin beta`, o Dolphin orienta o agente a registrar descobertas confirmadas e úteis em sessões futuras: convenções do repositório, regras de negócio, procedimentos validados e instruções permanentes do usuário. Pedidos pontuais, hipóteses, código bruto e segredos não entram. Na compactação ele também revisa o texto da conversa que vai sair do contexto. No encerramento, revisa o trecho ainda não analisado. Para isso faz uma chamada adicional ao modelo ativo do Pi, sem repassar saídas de ferramentas, imagens, blocos de código ou raciocínio interno. Apenas os fatos extraídos vão para o Hindsight. O Dolphin desativa a consolidação automática nos bancos que cria.
- Se o menu nunca foi usado, `DOLPHIN_HINDSIGHT_LEARN=1` (ou o nome antigo `BDI_HINDSIGHT_LEARN=1`) ainda ativa o aprendizado. Uma escolha salva no Pi tem prioridade. Com o aprendizado desativado, `/belief` continua funcionando.
- Para recuperar memória, a extensão envia ao Hindsight uma consulta curta baseada no pedido atual e no trabalho pendente. Use uma instância autorizada a receber essas informações. Sem um agente selecionado, a sessão não consulta nem grava memória.
- A conexão e os perfis ficam na configuração local do Pi, fora do repositório. O valor da chave não é salvo pelo Dolphin. Se a sincronização falhar ou atingir o limite de 12 segundos por etapa (revisão ou envio), o progresso fica salvo na sessão. Ao retomá-la, a próxima compactação ou o próximo encerramento tenta continuar de onde parou. `/reload` não sincroniza a memória. `/dolphin status` mostra quantos fatos foram registrados, enviados, aguardam envio ou aguardam consolidação.

## Desenvolvimento

Qualquer branch pode abrir PR para `main`, inclusive branches de forks. O check
obrigatório **Validate** verifica o título do PR, as dependências e os testes.
A proteção também se aplica a administradores e bloqueia push direto, force push
e exclusão da `main`. Não há exigência de aprovação de outro colaborador. A
`develop` continua disponível para integrar mudanças antes de abrir um PR.

Os PRs usam títulos Conventional Commits. `fix: corrigir memória` gera patch,
`feat: adicionar agente` gera minor e `feat!: alterar API` gera major. Os demais
tipos (`docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore` e
`revert`) também geram patch: todo PR integrado recebe uma versão.

O merge usa **squash**, com o título do PR como mensagem do commit. Depois do
merge, o CI valida novamente e publica uma tag SemVer e uma GitHub Release com
notas automáticas, apontando para esse commit. Se vários PRs entrarem próximos,
cada commit recebe sua própria versão; reexecutar o workflow não duplica releases.
As versões publicadas são identificadas pelas tags e pela página de releases.
O `package.json` não é incrementado pela automação e não há publicação no npm.

```sh
npm ci --ignore-scripts
pi -e ./extensions/dolphin.ts
npm test
```

Os testes exercitam a extensão em Pi com um modelo simulado e sem acessar um Hindsight real. Por padrão usam o Pi 1.5.2 fixado nas dependências de desenvolvimento. Para testar outra instalação, configure `PI_NODE_MODULES` com o caminho do `node_modules` que contém os pacotes do Pi.
