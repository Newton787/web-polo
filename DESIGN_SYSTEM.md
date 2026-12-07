# Design System — POLO

## Princípios

Interface escura, compacta e legível para monitoramento geoespacial. O vermelho é
uma assinatura institucional, não uma classificação de risco. As regras e
paletas dos produtos científicos permanecem independentes da identidade visual.
O nome oficial apresentado na interface é **POLO**; Web POLO e POLOWEB são
designações do projeto, não da marca.

## Tokens

Os tokens globais estão em `assets/css/style.css`, em `:root`:

- `--brand-*`: identidade e interação; `--button-*`: estados dos botões.
- `--bg-*`, `--border-*` e `--text-*`: superfícies, divisórias e tipografia.
- `--status-*`: estados operacionais, sempre acompanhados de texto.
- `--chart-*`: séries de gráficos futuros, sem substituir paletas científicas.
- `--anomaly-*`: cores existentes da legenda cartográfica. Devem corresponder
  aos valores de `anomalyColor` em `assets/js/grid.js`.
- `--shadow-*`, `--radius-*`, `--transition-*` e `--focus-ring`: efeitos,
  dimensões e foco de teclado.
- `--body`, `--display` e `--mono`: Inter, Space Grotesk e JetBrains Mono quando
  instaladas, com alternativas locais. Não é necessário baixar fontes.

O texto secundário usa `#9CA9B9`, e o token de texto discreto foi clareado para
`#A0ADBD` para legibilidade sobre superfícies elevadas. A cor de erro é
`#FF5252` e não deve ser usada isoladamente para comunicar o estado.

## Marca

Os originais disponíveis são PNGs transparentes, não WebPs:
`assets/img/polo-texto.png` e `assets/img/polo-simbolo.png`, copiados do plugin.
`assets/img/polo-texto-dark.png` preserva o canal alfa e a geometria da marca
textual, com cor `#E53935` para o cabeçalho escuro. O símbolo original é o
favicon. Não distorcer nem recortar as marcas; preservar os originais.

## Componentes existentes

- Cabeçalho e painel: superfícies secundárias, bordas discretas e texto neutro.
- Análises: o botão de seleção identifica a análise; não repetir seu título no
  painel. Descrições metodológicas podem ser mantidas.
- Seletor de período: fundo elevado, seleção vermelha, `aria-pressed` e foco
  visível; o estado selecionado não depende apenas da cor.
- Métricas: cartões em superfície, valores em tipografia de destaque e
  identificador em fonte monoespaçada.
- Listas territoriais: barras no fundo das linhas proporcionais ao maior valor
  da lista, com valores numéricos visíveis e barra vazia quando todos são zero.
- Mapa: controles Leaflet, avisos e atribuição compatíveis com o tema, sem
  filtros nas imagens ou nos dados. A legenda preserva a paleta cartográfica.
- Telas estreitas: mapa e painel empilhados; transições desativadas quando a
  pessoa prefere movimento reduzido.

Ao criar novos componentes, usar os tokens, testar contraste de pelo menos
4,5:1 para texto normal e 3:1 para texto grande e componentes gráficos
essenciais, manter nomes acessíveis e testar teclado. Não criar estados
operacionais, gráficos ou classificações fictícios para preencher a interface.

## Limitações de acessibilidade

A seleção de um hexágono ainda exige clique no mapa; não há alternativa
equivalente por teclado ou leitor de tela. Os controles nativos do Leaflet
mantêm seus nomes originais em inglês. Uma avaliação WCAG completa e essas
melhorias permanecem pendentes.
