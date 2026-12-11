---
description: Padrão visual para criar ou alterar painéis do POLO
applyTo: "**/*.{html,css,js}"
---

# Padrão dos painéis POLO

Ao criar ou alterar um painel, consulte [DESIGN_SYSTEM.md](../../DESIGN_SYSTEM.md)
e os componentes existentes em `index.html` e `assets/css/style.css`. Reutilize
os tokens e classes existentes antes de criar estilos ou componentes novos.

- Mantenha a interface escura, compacta e legível, com superfícies e bordas
  discretas; use o vermelho como identidade e seleção, não como risco genérico.
  Preserve as paletas científicas e os significados próprios de cada produto.
- Organize conteúdo em seções `control-section`, com `section-title`, títulos
  claros e informações secundárias discretas. Não repita no painel o título
  já identificado pelo seletor da análise.
- Use os padrões existentes para seletores, cartões, gráficos e rankings.
  Identifique seleções e tendências também por texto, símbolo ou estado
  acessível, nunca somente pela cor.
- Posicione legendas cartográficas junto ao mapa, seguindo as legendas das
  análises existentes. Quando não couberem, ofereça rolagem horizontal por
  toque e teclado; preserve as notas necessárias à interpretação do dado.
- Use `details` e `summary` para informações complementares, mantendo visíveis
  os avisos essenciais, o estado de carregamento e eventuais erros.
- Preserve a adaptação a telas estreitas, o foco visível e a preferência por
  movimento reduzido. Forneça nomes acessíveis e alternativas textuais ou
  tabelas para gráficos; valide contraste e navegação por teclado.
- Use dados reais e identifique valores indisponíveis, períodos parciais e
  limitações relevantes; não invente valores para preencher a interface.

Exemplo: para um novo produto cartográfico, reutilize a estrutura das legendas
do mapa e seus tokens em vez de criar uma legenda duplicada na barra lateral.
Adapte símbolos e explicações à semântica do produto.
