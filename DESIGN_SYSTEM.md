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
- A distribuição espacial usa as cores de `DISTRIBUTION_LEGEND` em
  `assets/js/grid.js`, compartilhadas com o gerenciador de camadas.
- Os focos operacionais usam os tokens `--fire-*` por faixa de idade, também
  nas legendas. A faixa de 30 a menos de 90 dias usa 65% de opacidade no mapa
  e nos símbolos das legendas; os controles de opacidade da camada continuam
  aplicados separadamente.
- `--shadow-*`, `--radius-*`, `--transition-*` e `--focus-ring`: efeitos,
  dimensões e foco de teclado.
- `--body`, `--display` e `--mono`: Inter, Space Grotesk e JetBrains Mono quando
  instaladas, com alternativas locais. Não é necessário baixar fontes.

O texto secundário usa `#9CA9B9`, e o token de texto discreto foi clareado para
`#A0ADBD` para legibilidade sobre superfícies elevadas. A cor de erro é
`#FF5252` e não deve ser usada isoladamente para comunicar o estado.

## Marca

O cabeçalho usa `assets/img/polo-amazonia-logo.png` e o favicon usa
`assets/img/polo-amazonia-icon.png`. São versões reduzidas dos PNGs transparentes
fornecidos. Não distorcer nem recortar as marcas; preservar
os originais.
No computador, `assets/img/polo-map-logo.png` aparece no canto superior direito
do mapa sem interceptar interações; a marca não é exibida no celular.

## Componentes existentes

- Áreas prioritárias: análise regional experimental com dados atuais,
  identificados pelo período UTC e acompanhados de aviso de desatualização. O kernel
  de raio 22 km e limiar 30 usa no mínimo 26 detecções; a área passa quando tem
  três grupos desconectados de hexágonos válidos de 5 km, cada um com pelo menos
  10 detecções no kernel original. O envoltório convexo é área de atenção, não
  perímetro de incêndio. As estatísticas contam focos no envoltório e podem
  sobrepor áreas. O gráfico e a tabela mostram sete dias UTC; a tendência
  compara os últimos três dias completos com os três anteriores, com limites
  de ±20% e indicação de nova atividade quando a base é zero. É tendência de
  registros, não diagnóstico de fogo; a cobertura pode ser incompleta, e FRP
  indisponível não é zero. As séries usam o perímetro fixo daquele resultado;
  os perímetros e identificadores podem mudar em cada atualização.
  A descrição fica em “+info”; a análise regional e o estado dos dados
  permanecem visíveis mesmo com as informações recolhidas.
  A lista apresenta cartões compactos com identificação, área aproximada do
  envoltório em hectares (EPSG:5880), focos em sete dias e tendência textual;
  esse tamanho não representa área queimada. A área selecionada tem destaque e
  rótulo próprios.
  Uma linha discreta mostra os sete valores diários em ordem cronológica e escala
  individual, sem indicar risco. O accordion apresenta a evolução junto ao
  cartão; recolhê-lo desfaz a seleção no mapa, e selecionar no mapa revela o
  cartão correspondente. No computador, quando há cartões antes e depois,
  a rolagem mantém o cartão anterior visível acima da seleção. A tabela
  recolhível mantém os valores UTC e FRP, inclusive dados indisponíveis.
  Ao selecionar uma área, aros numerados mostram apenas os focos no seu
  envoltório nos mesmos sete dias UTC das estatísticas. Os números 1 a 7
  indicam intervalos de 24 horas anteriores ao foco mais recente da área,
  não dias do calendário; as cores vão do vermelho (1) ao azul (7), com
  legenda própria. Os aros têm diâmetro ilustrativo de 375 m no mapa
  e mudam de tamanho com o zoom; não representam área queimada. A tabela
  recolhível mostra as contagens por faixa relativa. A camada acompanha a
  visibilidade da análise e falhas no carregamento são informadas no cartão.
  A área selecionada mantém apenas o contorno; as demais conservam o preenchimento.
  O ranking territorial conta envoltórios distintos que intersectam estados,
  municípios, UCs e TIs, usando limites operacionais completos e permitindo
  sobreposição; a seleção filtra cartões e mapa. As séries e os focos de cada
  cartão continuam relativos ao envoltório inteiro, não ao recorte territorial.
- Ao entrar, o diálogo de boas-vindas apresenta o propósito e as limitações dos
  dados. “Não mostrar novamente” salva a preferência no navegador; “Sobre o POLO”
  no rodapé permite reabri-lo e alterar essa escolha. Quando o armazenamento
  estiver indisponível, o diálogo informa que a preferência não pode ser salva.
- Cabeçalho e painel: superfícies secundárias, bordas discretas e texto neutro.
- Avisos sobre o mapa possuem fechamento acessível; novas mensagens continuam
  sendo apresentadas e as informações essenciais permanecem nos painéis.
- O botão de localização solicita permissão apenas ao ser acionado e mostra uma
  posição pontual e o raio de precisão informado pelo aparelho; não acompanha
  deslocamentos automaticamente. A posição é aproximada e pode estar fora da
  área coberta pelo mapa. Ao centralizar, fornecedores de mapas e camadas podem
  receber requisições relativas à área visualizada.
- A exportação de PDF georreferenciado captura a área visível do mapa e suas
  camadas como imagem única em Web Mercator (EPSG:3857), incluindo referências
  e data de geração. Para os mosaicos diários NASA visíveis, inclui também a
  data selecionada para o centro e o aviso sobre a cobertura. O PDF é um retrato estático, não atualiza os dados e não
  preserva camadas separadas; consulte a precisão do GPS no leitor em campo.
  A exportação informa erros de carregamento ou captura em vez de omitir imagens.
- A navegação territorial apresenta um botão “+” vermelho na mesma linha do
  caminho. O botão permanece acessível quando o caminho rola.
- No celular, mantenha o toque sobre um estado ou município para iniciar a
  seleção múltipla; toques seguintes acrescentam territórios do mesmo tipo.
  O mapa não reenquadra durante a seleção. A aba vermelha à esquerda limpa o
  recorte e encerra o modo. A vibração depende do suporte do navegador e aparelho;
  o destaque territorial e a aba indicam o modo mesmo sem vibração.
- O rodapé abre o diálogo “Sobre o criador”, com apresentação, imagem fornecida
  e link externo. O diálogo é rolável em telas pequenas e pode ser fechado pelo
  botão ou pela tecla Escape.
- No computador, o botão circular vermelho abre o gerenciador à esquerda e
  volta à superfície neutra quando aberto. Ele também permite arrastar ou usar
  as setas para ajustar a largura; o mapa ocupa o espaço restante e preserva
  seu centro. No celular, um
  deslize horizontal em qualquer sentido alterna os painéis lado a lado; as
  setas do teclado também permitem alternar. O convite permanece no lugar
  durante o deslize e seus textos acompanham o painel ativo; ele rola
  normalmente na vertical.
  O mapa e a rolagem vertical mantêm suas interações.
- O gerenciador apresenta a base cartográfica e permite adicionar limites
  territoriais publicados, ajustar a opacidade na própria barra e ordenar as
  camadas de referência por arraste vertical ou teclado. Seus controles vermelhos
  usam a mesma cor dos controles selecionados no painel territorial.
  O mínimo da barra fica entre o ícone da legenda e o marcador de visibilidade:
  0% desliga a camada e aumentar a opacidade volta a ligá-la. Ao religar pelo botão, restaura-se a
  última opacidade anterior ao zero. A aba vermelha do X permanece visível
  independentemente da opacidade. Legendas compostas usam um ícone de quadrados
  sobrepostos e exibem as sublegendas numa caixa abaixo da barra; marcadores
  preenchidos indicam itens ligados e contornos indicam itens desligados.
  Legendas simples usam a cor correspondente. Tocar ou acionar por teclado o
  ícone da legenda abre a descrição da respectiva camada abaixo da barra; a
  descrição não altera a visibilidade ou a opacidade. As sublegendas das
  unidades de conservação ligam e desligam cada esfera apenas no mapa de
  referência; a base cartográfica permanece fixa. A camada fixa Inteligência territorial
  controla a visibilidade e a opacidade da análise selecionada nas abas, preservando
  essas escolhas ao trocar de análise. Os limites de navegação, recortes e estatísticas
  não são alterados. O catálogo apresenta cartões em três colunas, com tipo e
  estado da camada; cada cartão adiciona ou remove a camada, permanecendo
  temporariamente indisponível durante o carregamento. Os cartões ficam em seções
  expansíveis de bases cartográficas, vetoriais, imagens NRT,
  meteorologia e imagens de satélite. As bases Esri de imagem, ruas e sobreposição
  de vias e rótulos usam miniaturas estáticas distintas, com créditos no catálogo,
  no mapa e no PDF; a ordem das camadas determina a composição. O uso de mapas
  estáticos da Esri está sujeito aos termos e atribuições do fornecedor.
  O GOES-19 Canal 13 fica na seção de meteorologia junto ao vento;
  os outros produtos GOES-19 permanecem em imagens NRT. As miniaturas GOES-19
  são recortes ilustrativos estáticos de 10/12/2026
  às 18h20 UTC, obtidos do NASA GIBS / NOAA GOES-19. MODIS e VIIRS mostram
  mosaicos de 10/12/2026; os ventos usam o quadro GFS de 11/12/2026, 15h UTC.
  Sentinel-2 mantém sua miniatura ilustrativa. Nenhuma representa condições
  atuais. MODIS/Aqua e VIIRS/NOAA-20 e NOAA-21 usam mosaicos diários de
  refletância corrigida em cores naturais do NASA GIBS. Para o centro do mapa,
  procura-se a data global mais recente e até sete dias anteriores, verificando
  pixels de um bloco; a data selecionada aparece no cartão e no PDF. A busca é
  refeita ao mover o mapa, ao exibir a camada e a cada 30 minutos. Pixels escuros
  são uma estimativa de ausência de dados e podem excluir uma imagem válida;
  outras áreas podem ter lacunas ou nuvens. Se a busca falhar ou não encontrar
  imagem, o aviso aparece e a imagem deixa de ser exibida. A busca abre as seções correspondentes
  e, ao ser limpa, restaura os estados anteriores. O catálogo fecha pelo botão,
  por Escape ou ao clicar fora; adicionar ou remover uma camada mantém o catálogo aberto.
  No celular, o catálogo sobe até a borda inferior do mapa, sem encobri-lo,
  e acompanha as mudanças de tamanho do mapa. O título e o botão de fechar
  destacado permanecem visíveis durante a rolagem; o mesmo conteúdo é
  reutilizado nos dois layouts.
- O gerador interno `tools/miniaturas.html` não integra a publicação do Pages.
  Com um servidor local iniciado na raiz (por exemplo,
  `python -m http.server 48824 --bind 127.0.0.1`), abra
  `http://127.0.0.1:48824/tools/miniaturas.html`, escolha a camada, datas UTC e
  gere a prévia em canvas. O botão baixa um PNG; substitua manualmente o arquivo
  correspondente em `assets/img` e atualize datas e créditos no catálogo. A
  ferramenta não atualiza miniaturas automaticamente e não inclui Sentinel-2.
  Ela requer acesso às fontes e aos dados locais; vento exige previsão válida.
  Para bases Esri, mantenha as atribuições apresentadas e verifique a licença
  aplicável ao uso de mapas estáticos antes de publicar.
- Ventos a 10 m e em 850 hPa: previsões GFS/NOAA obtidas do repositório público
  NOAA na AWS, processadas na publicação do site e atualizadas aproximadamente
  a cada hora com cache compartilhado. O navegador consulta cada arquivo ao
  adicionar a camada e verifica atualizações a cada hora enquanto visível.
  Usa o ciclo mais recente com horizonte completo disponível. Cada nível apresenta
  nove quadros em intervalos de três horas, do horário de grade mais recente até
  24 horas depois; quando o cache é usado, resta menos tempo de previsão. A grade
  publicada de 0,25° é amostrada a 1° sobre a região,
  com interpolação visual entre pontos; cores indicam velocidade em m/s.
  Partículas indicam direção e velocidade relativa, não trajetórias reais ou
  transporte de fumaça. Com movimento reduzido, são exibidos traços estáticos.
  A navegação do mapa é limitada à América do Sul e entorno (60°S–20°N,
  95°O–25°O), cobertos pela grade de vento. O zoom mínimo é ajustado à dimensão
  do mapa para manter a área visível dentro dessa cobertura.
  O ciclo e a validade do quadro ficam visíveis. Uma previsão mais antiga que
  quatro horas pode ser exibida com aviso enquanto seu intervalo ainda cobre o
  horário atual; falhas da fonte também são informadas. Quando o intervalo
  termina, a imagem é ocultada até chegar uma previsão válida. O nível 850 hPa
  fica aproximadamente a 1,5 km acima do nível do mar, com altura variável.
  Um servidor local estático não executa a atualização automática dos arquivos:
  no Windows, atualize-os com `python scripts\etl_vento.py --output data\live\vento.json`;
  o script também gera `vento_850.json`.
- A camada Sentinel-2 de cor natural mostra a cena mais recente de cada
  quadrícula encontrada nos últimos 90 dias com até 20% de nuvens na cena,
  independentemente do player. O filtro usa o percentual da cena inteira, não
  garante céu limpo no centro e pode deixar lacunas; cenas sem percentual válido
  não são exibidas. Não é uma imagem simultânea de toda a área.
  A descrição informa a data e hora da imagem efetivamente desenhada no centro
  do mapa, no fuso selecionado, ou indica quando ela não pode ser identificada.
  Sua exibição usa leitura parcial dos COGs públicos do Earth Search e é limitada
  à escala 1:1.500.000 ou mais próxima, estimada com pixels CSS de 96 dpi.
  Fora desse limite, o mapa exibe um aviso. Resultados incompletos e falhas
  também são informados. A consulta é limitada a 20 páginas de 100 registros e
  80 quadrículas por visualização; a atualização ocorre ao mover o mapa e a cada
  30 minutos.
- As três imagens GOES-East do NASA GIBS compartilham a mesma linha do tempo:
  um único player aparece abaixo de “Adicionar camada” enquanto houver pelo menos
  uma camada temporal. As barras mostram um indicador de estado e não repetem o
  player, com repetição ligada inicialmente. O Canal 13 exibe sob a barra a
  legenda de temperatura de brilho em °C fornecida para o POLO, baseada na
  [escala NASA GIBS](https://gibs.earthdata.nasa.gov/legends/Clean_Longwave_Infrared_Window_Band_H.png),
  com aviso de que não representa a temperatura do ar. A legenda do Fire
  Temperature RGB segue a [orientação NOAA](https://www.star.nesdis.noaa.gov/GOES/documents/QuickGuide_Fire_Temperature_RGB.pdf):
  interpreta qualitativamente as cores de possíveis focos, sem temperaturas
  numéricas, e informa as limitações de nuvens e superfícies. No gerenciador, seus
  elementos ficam em uma linha com rolagem horizontal por toque ou teclado.
  O horário do quadro
  GOES aparece na caixa de identificação do mapa sempre que uma camada temporal
  está visível, inclusive pausada; usa o fuso selecionado no cabeçalho. Em telas
  estreitas, a caixa mostra apenas o horário, em uma linha rolável quando necessário.
  As explicações dos indicadores ficam na descrição de cada camada;
  o carregamento não acrescenta mensagens transitórias que mudem a altura do
  player, mas erros continuam visíveis. O intervalo em minutos é selecionado em múltiplos de 10; horas e dias
  aceitam valores de 1 a 60. A velocidade varia de 1x a 7x, limitada pelo tempo
  de carregamento dos quadros. As horas usam o fuso do cabeçalho e o timestamp da requisição é UTC.
  A janela inicial cobre três horas até o último quadro publicado antes da
  margem de 20 minutos; atrasos e lacunas reais podem ser maiores. A disponibilidade
  é atualizada automaticamente a cada cinco minutos. O botão de acompanhar os
  quadros mais recentes inicia ativo e em vermelho; nesse modo a janela avança
  com os novos quadros. Selecionar outro quadro, alterar o período ou iniciar a
  reprodução desativa o acompanhamento, preservando a janela escolhida. O botão
  pode religar ou desligar o acompanhamento. A atualização não interrompe a
  reprodução. O indicador verde indica imagem em
  sincronia com o player, não transmissão sem atraso.
  Durante a troca, o triângulo cinza indica que o próximo quadro está sendo carregado.
  Um triângulo laranja indica quadro ausente; vermelho indica ausência
  de imagem no período ou falha. Não se desenha quadro antigo nessas situações.
  O carregamento usa buffers sobrepostos e desativa apenas nos tiles GOES o
  fade individual do Leaflet, evitando piscadas na troca sem alterar outras camadas.
  Após iniciar a reprodução, os tiles
  carregados são mantidos apenas em memória, até 128 MiB aproximados e 512 tiles, sem
  pré-busca nem armazenamento persistente. Ao atingir o limite, os próximos
  tiles são carregados normalmente; o buffer é descartado ao mudar o mapa,
  período, intervalo ou conjunto de camadas, ou ao remover o player.
  As cópias usam canvas, pois o Leaflet descarta as imagens ao remover cada camada.
  Raster GOES fica abaixo dos limites e
  focos, independentemente da ordenação das barras. Novos produtos temporais
  devem integrar-se à linha do tempo compartilhada, não criar players independentes.
- Identificação no mapa: nome do território e descrição da análise; municípios
  individuais incluem a sigla do estado, sem alterar a navegação territorial.
  No celular, a descrição aparece abaixo da navegação territorial, sem cartão no mapa.
- O cabeçalho mostra o horário atual no computador e o seletor de fuso em
  ambos os layouts, iniciado no fuso do navegador. A seleção converte os
  horários e limites exibidos sem alterar
  filtros ou agregações: dias e meses UTC continuam sendo períodos UTC, e
  janelas da anomalia de focos continuam definidas em Manaus. O gráfico diário
  identifica os limites dos intervalos convertidos, incluindo o dia parcial.
- Análises: o botão de seleção identifica a análise; não repetir seu título no
  painel. Descrições metodológicas podem ser mantidas. No gerenciador de camadas,
  a legenda da inteligência territorial acompanha a análise selecionada e
  permite ocultar cada classe apenas no mapa, sem alterar contagens ou estatísticas.
  As escolhas são mantidas ao alternar entre análises.
- Anomalia térmica: um ponto GOES-19 por agrupamento, métricas e recortes
  territoriais baseados no ponto representativo. A janela de 72 horas termina
  no fim do intervalo de dez minutos da varredura NOAA GOES-19 ABI-L2-FDCF mais recente nos
  limites dos nove estados integrais, incluindo todo o Maranhão. São aceitas as classes
  10, 11, 30 e 31; elas não eliminam falsos alarmes. O horário é o início da
  varredura, não a hora exata de observação do pixel. Sua idade é exibida quando
  os dados estão atrasados. O total conta
  agrupamentos detectados, não focos, e inclui ativos e sem detecção na hora
  mais recente. Os ativos têm registro na mesma hora UTC da última varredura
  global; no mapa, as inativas perdem opacidade linearmente conforme a idade
  da última detecção do grupo, de 100% no fim da janela a 0%
  no limite de 72 horas. A ausência de detecção não comprova
  que o fogo esteja extinto. Dados são provisórios. No celular, os pontos ativos
  têm raio 25% maior para facilitar a seleção; os demais permanecem inalterados.
- A introdução térmica e as informações sobre o GOES-19 ficam na caixa
  expansível “Entenda o dado”; a última detecção permanece visível fora dela.
- A legenda térmica apresenta símbolos e nota em uma linha, com rolagem horizontal
  por toque ou teclado quando necessário.
- A análise experimental de distribuição de focos substitui a visualização de
  desvio por hexágono. Usa células de lado 25 km e mostra resultado, distâncias
  ajustada e bruta, posição histórica, anos utilizados e excluídos e limitações.
  Seu recorte compreende os nove estados integrais, incluindo todo o Maranhão.
  O mapa distingue células com excesso destacado das demais; filtros de legenda
  afetam somente o mapa. Sem veredito, não apresenta células e identifica o motivo.
  A legenda fica junto ao mapa e avisa que ausência de cor não indica ausência
  de fogo. A classificação é exploratória, não uma probabilidade ou decisão
  operacional, e depende da escala, da janela e dos sensores.
  Estados, municípios, UCs e TIs detalham o resultado regional sem recalcular
  D ou veredito. Os focos e a referência regional são atribuídos aos territórios
  pelos centros da grade de lado 2,5 km, não pelos pontos originais; a referência
  usa, em cada célula fina, a média das proporções regionais dos anos válidos,
  multiplicada pelo total regional atual. Os totais de áreas sobrepostas não
  devem ser somados, mas cada célula fina conta uma vez na seleção múltipla.
  Centros fora dos limites podem fazer a soma dos recortes diferir do total
  regional; o esperado não é a média histórica absoluta de focos.
  Células e manchas destacadas são regionais e podem cruzar os limites.
  A série diária mostra focos nas células destacadas da janela selecionada,
  aplicadas igualmente aos últimos 30 dias; mudar a janela pode alterar toda a
  série. Dias sem registros na região são identificados, não tratados como zero.
  Sem veredito regional, referência territorial e série destacada ficam ocultas.
- O workflow diário gera e publica `distribuicao_focos_{dias}d.json` para os
  cinco períodos. Após publicar esta versão, execute primeiro a atualização
  diária completa para disponibilizar os arquivos antes das atualizações parciais.
- Estatísticas territoriais térmicas usam os mesmos recortes e navegação dos
  focos, mas contam agrupamentos pelo ponto da última detecção. Barras separadas
  mostram ativos e inativos, na escala do maior total da lista. O ranking prioriza
  ativos, desempata por inativos e depois por nome. Sobreposições podem aparecer
  em mais de um território, mas contam uma vez no total selecionado.
- A evolução térmica reconstrói agrupamentos para cada hora UTC nas últimas
  72 horas e conta os ativos no recorte usando o ponto representativo histórico.
  Cartões de 12, 24, 48 e 72 horas mostram a variação entre as
  médias das duas metades, com “Novo” para base zero e final positivo. O gráfico
  mostra média móvel de quatro horas e tendência linear, que não é previsão;
  a hora mais recente é
  parcial. Horas sem registros válidos mostram zero observado, sem garantir
  cobertura ou ausência de fogo. O eixo usa o fuso selecionado.
- Ao selecionar um agrupamento, as estatísticas territoriais e a evolução
  agregada dão lugar à evolução da anomalia; fechar o popup ou usar o botão
  de retorno as restaura. No eixo, as datas ficam à esquerda do primeiro e à
  direita do último horário, na mesma altura, no fuso selecionado, inclusive
  ao redimensionar o gráfico.
  Essa evolução usa 12 intervalos UTC de 10 minutos
  até a última detecção do próprio grupo. Cada FRP médio é normalizado pelo
  maior FRP médio dos intervalos exibidos. A média móvel usa até quatro
  intervalos consecutivos com FRP válido, somente na sequência que termina
  na última coleta. Começa com os valores disponíveis e não é exibida se a
  sequência tiver menos de dois intervalos. Lacunas não são zero. A variação
  compara a primeira e a última média dessa sequência, sendo indisponível
  quando não há linha ou a primeira média é zero. A união de buffers ao longo de 72 horas
  pode conectar focos distantes por caminhos sucessivos.
- A atualização térmica é programada a cada 10 minutos em
  `.github/workflows/anomalia-termica.yml`. Ela reutiliza o artefato Pages da
  última execução bem-sucedida de `.github/workflows/anomalia-diaria.yml` para
  o mesmo commit e substitui apenas o produto térmico. Após publicar uma nova
  versão do código, execute primeiro o workflow diário; sem seu artefato
  disponível, a atualização térmica falha explicitamente. Agendamentos do
  GitHub podem sofrer atrasos. As varreduras processadas são mantidas em cache
  incremental do Actions por até 144 horas; falhas ou varreduras ausentes são
  informadas e períodos históricos incompletos não são apresentados como zero.
  A aba consulta o produto a cada 10 minutos enquanto
  estiver selecionada.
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
- Cada minicard conta uma faixa exclusiva de idade, com limite inferior inclusivo
  e superior exclusivo. Os cartões são independentes e podem ser combinados ou
  desativados; inicialmente estão selecionadas as faixas até menos de 3 dias.
  Seus números respeitam os filtros de satélite e território, não a seleção de faixas.
- O painel de legendas fica oculto enquanto o gerenciador está aberto, no computador
  e no celular. Fechado o gerenciador, apresenta a legenda territorial e ganha abas
  para as camadas adicionadas; as abas permitem navegação por toque e teclado.
  No computador, todas as legendas seguem a altura da legenda de focos: título à
  esquerda na primeira linha e conteúdo centralizado na segunda quando cabe,
  com rolagem horizontal por toque ou teclado quando necessário. A escala do
  Canal 13 aparece centralizada abaixo do título; seu aviso fica na linha do
  título e pode ser rolado quando necessário. A imagem pode ser aberta ampliada.
  Remover uma camada remove sua aba; camadas ocultas são identificadas por texto.
  Imagens sem escala temática exibem sua descrição, sem inventar classes.
  A legenda de idade aparece somente no modo de focos: na base do mapa no computador
  e imediatamente abaixo dele no celular. Cada faixa pode ser ligada ou desligada
  na legenda do mapa, em sincronia com o gerenciador de camadas; o filtro altera
  apenas os pontos no mapa, não as contagens ou estatísticas. No celular, ocupa uma linha com rolagem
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
