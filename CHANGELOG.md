# Changelog

## [0.1.2] - 2026-12-07

- O rodapé mostra o agente uma única vez, com destaque só no texto do Dolphin.
- Ao sair do Pi ou trocar de sessão, o Dolphin tenta enviar e consolidar evidências pendentes no Hindsight, sem depender da compactação. Se não concluir, retoma a partir do progresso salvo.

## [0.1.1] - 2026-12-07

- `/agents connect` detecta o Hindsight na porta local padrão, sem pedir a URL quando o serviço está pronto.
- O assistente tem opções para abrir o guia de instalação, testar novamente, usar Hindsight Cloud ou informar uma URL e credencial. Não instala software sozinho.
- Os perfis existentes mantêm os mesmos bancos e credenciais.

## [0.1.0]

- Primeira versão do Dolphin, com perfis de agentes, memória no Hindsight, objetivos e compromissos no Pi.
