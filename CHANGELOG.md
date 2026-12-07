# Changelog

## [0.1.3] - 2026-12-07

- Quando o aprendizado está ativo, o Dolphin registra descobertas úteis em sessões futuras e revisa o trecho ainda não analisado da conversa antes da compactação e ao sair com `/quit`. Não exige `/belief`.
- `/dolphin status` mostra fatos registrados, enviados e pendentes no Hindsight. O resumo também aparece após a sincronização.
- `/dolphin beta` permite ativar e desativar o aprendizado sem configurar variáveis no terminal. Use Enter para alternar, Ctrl+S ou S para salvar com uma única confirmação, e Esc para sair ou descartar alterações.

## [0.1.2] - 2026-12-07

- O rodapé mostra o agente uma única vez, com destaque só no texto do Dolphin.
- Ao sair do Pi ou trocar de sessão, o Dolphin tenta enviar e consolidar evidências pendentes no Hindsight, sem depender da compactação. Se não concluir, retoma a partir do progresso salvo.

## [0.1.1] - 2026-12-07

- `/agents connect` detecta o Hindsight na porta local padrão, sem pedir a URL quando o serviço está pronto.
- O assistente tem opções para abrir o guia de instalação, testar novamente, usar Hindsight Cloud ou informar uma URL e credencial. Não instala software sozinho.
- Os perfis existentes mantêm os mesmos bancos e credenciais.

## [0.1.0]

- Primeira versão do Dolphin, com perfis de agentes, memória no Hindsight, objetivos e compromissos no Pi.
