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
O cabeçalho usa `assets/img/polo-amazonia-texto-dark.png`. O símbolo original é
o favicon. Não distorcer nem recortar as marcas; preservar os originais.

## Componentes existentes

- Cabeçalho e painel: superfícies secundárias, bordas discretas e texto neutro.
- Identificação no mapa: nome do território e descrição da análise; municípios
  individuais incluem a sigla do estado, sem alterar a navegação territorial.
  No celular, a descrição aparece abaixo da navegação territorial, sem cartão no mapa.
- Análises: o botão de seleção identifica a análise; não repetir seu título no
  painel. Descrições metodológicas podem ser mantidas.
- Seletor de período: fundo elevado, seleção vermelha, `aria-pressed` e foco
  visível; o estado selecionado não depende apenas da cor.
- Métricas: cartões em superfície, valores em tipografia de destaque e
  identificador em fonte monoespaçada.
- Estatísticas territoriais: cartões centralizados e clicáveis selecionam NOAA-20,
  NOAA-21 ou ambos no cartão de total em largura dupla, com seleção vermelha e
  `aria-pressed`. O total respeita o filtro; o sensor não selecionado é indicado
  como indisponível, não como zero.
- Painel de focos: satélites, período, ranking territorial, evolução e distribuição
  mensal nessa ordem. O cabeçalho com a marca e navegação territorial permanece fixo.
- A legenda de idade aparece somente no modo de focos: na base do mapa no computador
  e imediatamente abaixo dele no celular. No celular, ocupa uma linha com rolagem
  horizontal por toque ou teclado. Ao rolar, o mapa e a legenda encolhem até 45%
  da tela e permanecem fixos abaixo do cabeçalho; o painel continua rolando.
- Explicações complementares da aba de focos ficam em seções nativas `+info`,
  que exibem `-info` quando abertas, na cor da marca; avisos de erro, estados de carregamento e distinções essenciais
  dos dados permanecem visíveis.
- Listas territoriais: ranking com posição, valor, percentual do total único da
  seleção e barra proporcional ao maior valor da lista; áreas sobrepostas podem
  somar mais de 100%. As linhas oferecem retorno ao nível territorial anterior:
  do município ao estado e do estado ou de outros recortes à Amazônia Legal.
  Setas aparecem ao passar o mouse, ao focar ou em telas de toque. Sem focos,
  percentuais ficam indisponíveis e barras vazias.
- Evolução dos focos: cinco abas compactas mostram janela e variação com
  símbolo, texto e cor semântica; a selecionada usa vermelho e `aria-selected`.
  Barras corais em degradê e linha âmbar identificam as séries por forma e
  legenda; a linha tracejada de 3 dias identifica a referência de 24h. Há
  tooltip, navegação por teclado e tabela acessível.
- Distribuição mensal: barras pareadas na mesma escala, valores e variações
  frente ao mês anterior e à média; cores interpoladas vão do verde ao vermelho,
  com neutralidade de −15% a +15%. Comparações ao mês anterior são contornadas;
  as da média têm fundo preenchido e o mês parcial usa bordas tracejadas.
  O mês parcial usa listras e os meses futuros são indisponíveis. O asterisco
  identifica médias com menos de dez anos; detalhes metodológicos têm acesso
  por mouse, toque e teclado.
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
