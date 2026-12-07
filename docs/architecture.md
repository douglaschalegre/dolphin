# Arquitetura do Dolphin

As vistas seguem o [modelo C4](https://c4model.com/): contexto do sistema, unidades de execução e armazenamento, e componentes. **O Dolphin é uma extensão dentro do processo do Pi, não um daemon nem um segundo runtime de agentes.** As vistas descrevem a implementação publicada, não uma integração futura com ferramentas de notas.

## C1 · Contexto do sistema

O usuário interage com o Dolphin pelo Pi. O Pi executa o ciclo de trabalho com seu provedor de modelo. O Hindsight é o serviço externo que guarda e recupera a memória de longo prazo.

```mermaid
flowchart LR
    U["Pessoa<br/>Desenvolvedor(a) usando o terminal"]
    D["Sistema em foco<br/>Dolphin no Pi<br/>Perfis, memória, objetivos e compromissos"]
    M["Sistema externo<br/>Provedor de modelo<br/>Configurado no Pi"]
    H["Sistema externo<br/>Hindsight<br/>Memória de longo prazo"]
    W["Sistema externo ao Dolphin<br/>Workspace e ferramentas do Pi"]

    U -->|"Envia pedidos e usa comandos"| D
    D -->|"Pi envia contexto e recebe respostas"| M
    D -->|"Dolphin consulta e consolida memória"| H
    D -->|"Pi executa as ferramentas autorizadas"| W

    classDef focus fill:#dbeafe,stroke:#2563eb,color:#102a4c
    class D focus
```

## C2 · Execução e armazenamento

Há um processo local, o **Pi com a extensão Dolphin**, e dois tipos de dados locais distintos: o catálogo de perfis e o histórico da sessão. O serviço Hindsight fica fora dessa fronteira, mesmo quando está na mesma máquina, e hospeda um banco separado para cada perfil.

```mermaid
flowchart TB
    U["Pessoa<br/>Terminal"]
    M["Sistema externo<br/>Provedor de modelo"]
    H["Sistema externo · HTTP API<br/>Instância Hindsight<br/>Um banco por perfil"]

    subgraph LOCAL["Ambiente local do Pi"]
        P["Aplicação · Node.js<br/>Pi CLI + extensão Dolphin<br/>Menu, estado ativo e ciclo do agente"]
        C[("Arquivo JSON local<br/>Catálogo de perfis e referência à chave")]
        S[("Histórico da sessão do Pi<br/>Perfil selecionado, pendências e trace")]
        K["Ambiente do processo<br/>Credencial fornecida pelo usuário"]
    end

    U -->|"Comandos e painel do terminal"| P
    P -->|"Lê e atualiza cadastro"| C
    P -->|"Carrega / grava registros da sessão"| S
    K -->|"Fornece a chave; o catálogo não contém seu valor"| P
    P -->|"API do modelo configurado no Pi"| M
    P -->|"API Hindsight: banco, recall, retain e consolidate"| H

    classDef focus fill:#dbeafe,stroke:#2563eb,color:#102a4c
    class P focus
```

## C3 · Componentes da extensão

Os componentes TypeScript compartilham o processo do Pi. A extensão usa a API de sessão do host para trocar de agente; não reutiliza o transcript de outro perfil como contexto ativo.

```mermaid
flowchart LR
    Pi["Pi · API de extensões e sessões"]
    H["Hindsight · API HTTP"]

    subgraph D["Dolphin · extensão TypeScript"]
        U["Interface de terminal<br/>Comandos, menu, rodapé e painel"]
        A["Perfis · lib/agents.ts<br/>Catálogo, conexão e vínculo com o banco"]
        E["Coordenação · extensions/dolphin.ts<br/>Objetivos, compromissos e avaliações"]
        Q["Memória · adaptador da sessão<br/>Fila, recall, consolidação e trace"]
        C["Cliente HTTP · lib/hindsight.ts<br/>Provisionamento e operações do banco"]
    end

    Pi -->|"Entrega comandos e eventos de sessão"| U
    U -->|"Cria, seleciona e remove perfis"| A
    U -->|"Adiciona fatos, objetivos e ações"| E
    A -->|"Fornece o banco do perfil selecionado"| Q
    A -->|"Solicita criação de banco"| C
    Pi -->|"Eventos de contexto e pré-compactação"| Q
    Q -->|"Passa fatos relevantes à deliberação"| E
    Q -->|"Consulta e sincroniza evidências"| C
    C -->|"JSON / HTTP"| H
    E -->|"Usa o loop e as ferramentas nativas"| Pi

    classDef focus fill:#dbeafe,stroke:#2563eb,color:#102a4c
    class U,A,E,Q,C focus
```

## O caminho de um fato

1. **Entrada.** `/belief` adiciona imediatamente um fato ao estado ativo e cria uma pendência na sessão. Se o aprendizado pelo agente estiver habilitado, ele também pode selecionar evidências curtas para a fila. Evidência selecionada pelo agente não vira um fato adotado imediatamente.
2. **Compactação.** Em `session_before_compact`, o Dolphin faz `retain` do lote pendente e solicita `consolidate` no banco do perfil. Ele espera até oito segundos no total. Em falha ou demora, registra o progresso para tentar novamente numa próxima compactação. O resumo continua sendo responsabilidade do Pi.
3. **Recuperação.** Ao preparar o contexto, o Dolphin faz `recall` de observações consolidadas daquele banco usando uma consulta curta. O trace da sessão registra o texto usado e os identificadores das referências disponíveis. Uma revisão posterior no Hindsight não muda o texto registrado para a decisão anterior.

Como exemplo, o trabalho e o pessoal podem ter projetos chamados **Atlas**. Atualizar a crença sobre o Atlas da empresa altera somente o banco da empresa. Ao revisar uma decisão antiga, o trace mostra o que o agente recebeu naquela execução, não a crença mais recente.

### Limites importantes

- **Dois bancos, não dois sandboxes.** Perfis não mudam as permissões do Pi sobre o workspace. Perfis criados com a mesma conexão também reutilizam sua credencial.
- **Sessão e banco têm funções diferentes.** O estado de execução de objetivos e compromissos vive na sessão em execução; o banco durável guarda a memória. Uma sessão sem persistência não garante que pendências sobrevivam à saída.
- **Fatos selecionados, não espelhamento de conversas.** O Dolphin não envia transcripts ou arquivos inteiros automaticamente. A consulta de recall e a evidência retida saem para a instância configurada; o Pi também pode enviar a memória recuperada ao seu provedor de modelo como contexto.
- **Sem migração implícita.** Remover um perfil não remove o banco nem o histórico. O antigo SQLite do protótipo não é lido ou migrado pela extensão.
