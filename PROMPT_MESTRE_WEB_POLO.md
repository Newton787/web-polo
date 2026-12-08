# PROMPT MESTRE — WEB POLO (VS CODE + GITHUB COPILOT AGENT MODE)

Atue como um Engenheiro de Software Sênior especialista em WebGIS, Sensoriamento Remoto, Python Geoespacial (GeoPandas + Google Earth Engine) e Arquitetura PWA Serverless.

Seu objetivo é evoluir o plugin de QGIS "POLO" para o **Web POLO**: uma plataforma WebGIS responsiva, Dark Mode nativo e instalável como PWA, destinada a pesquisa/educação sem monetização, hospedada como site estático no **GitHub Pages (`github.io`)** e alimentada por pipelines automatizados em Python no **GitHub Actions**. Inspecione os arquivos efetivamente disponíveis no workspace; não presuma que referências citadas neste documento estejam presentes.

---

## 1. REGRAS ARQUITETURAIS INEGOCIÁVEIS

1. **Recorte Territorial — Amazônia Legal Integral:**
   - Utilizar o limite da **Amazônia Legal** contemplando **todos os 9 estados integralmente** (`AC`, `AM`, `AP`, `MA`, `MT`, `PA`, `RO`, `RR`, `TO`), **sem** recortar por limite de bioma, para preservar a integridade territorial de municípios em estados de transição (como MT, TO e MA).
2. **Padrão Métrico Global (`EPSG:5880`):**
   - **TODOS os cálculos espaciais e métricos** (estimativa de densidade de Kernel, raios de busca, buffers, áreas em hectares `area_ha` de polígonos `CORE`/`CORE24`, distâncias e grade hexagonal de 5 km) devem ser executados obrigatoriamente em **`EPSG:5880` (SIRGAS 2000 / Brazil Polyconic)**, evitando cálculos em graus decimais ao atravessar todos os fusos da Amazônia Legal (18S a 23S).
   - `EPSG:5880` não é uma projeção equivalente e não elimina toda distorção de área. Documentar essa limitação e validar áreas contra uma referência geodésica/equivalente antes de apresentá-las como medidas precisas.
   - Reprojetar para **`EPSG:4326`** exclusivamente na etapa final de serialização dos arquivos `.geojson` para o navegador.
3. **Focos de calor — ingestão INPE BDQueimadas e sensores controlados:**
   - Usar os CSVs públicos do **INPE BDQueimadas** como fonte de ingestão. Os arquivos podem conter vários sensores; filtrar explicitamente o sensor em cada produto, sem misturar detecções de satélites diferentes por padrão.
   - Para focos operacionais, usar somente **NOAA-20** e **NOAA-21**. Usar fusão NOAA-20 + NOAA-21 nas camadas de focos, Áreas Prioritárias (7d) e Situações Críticas (6h). Não usar outros sensores do CSV nesses produtos.
   - **Série histórica de referência:** usar `NPP-375` (Suomi-NPP) de 2012 até **2019-12-31** e `NOAA-20` a partir de **2020-01-01**, conforme escolha do usuário. Não incluir NOAA-21 nesta série. Converter `DataHora` de UTC/GMT para `America/Manaus` e considerar somente passagens entre **10:00 inclusiva e 22:00 exclusiva**. Preservar a identificação da época/sensor e documentar a transição; não substituir silenciosamente datas sem dados por outro sensor.
   - Preservar o identificador original `Satelite` para auditoria. Tratar `NPP-375D` como código distinto; não o incorporar à série de referência sem validação do produto e de sua janela horária.
   - Não consultar FIRMS/NASA para os focos. O schema do BDQueimadas não contém `confidence`; não inventar nem derivar esse atributo. O `FRP` pode estar ausente, especialmente nos arquivos de 10 minutos, e deve permanecer `null`.
4. **Remoção de Colunas Legadas (`Fishnet`):**
   - No pipeline da grade hexagonal (`etl_fishnet_anomalia.py`), **REMOVER completamente** qualquer referência, filtro ou validação das colunas `R_lapsetime`, `Lapsetime` e `CLUSTER_ID`. Normalizar o schema do BDQueimadas (`DataHora`, `Satelite`, `FRP`, `Latitude`, `Longitude` e demais atributos disponíveis) sem descartar a proveniência do sensor.
5. **Caminhos Estritamente Relativos para GitHub Pages (`github.io`):**
   - Como o site será publicado em `https://<usuario>.github.io/<repositorio>/`, **TODOS os caminhos** em `index.html`, CSS, JS (`fetch(...)`), `manifest.json` e `service-worker.js` devem ser estritamente relativos (`./data/...`, `./assets/...`, `./manifest.json`). **NUNCA** iniciar caminhos com `/` absoluto.

---

## 2. ESTRUTURA DE DIRETÓRIOS DO REPOSITÓRIO

```text
/
├── index.html
├── manifest.json
├── service-worker.js
├── ARCHITECTURE.md
├── DEPLOY_GITHUB_PAGES.md
├── assets/
│   ├── css/
│   │   └── style.css
│   ├── img/
│   │   ├── icon.png
│   │   └── LOGO.png
│   └── js/
│       ├── map.js
│       ├── layers.js
│       ├── goes_player.js
│       ├── atmosphere.js
│       ├── charts.js
│       ├── drilldown_ui.js
│       ├── geopdf_export.js
│       └── timezone.js
├── data/
│   ├── raw/                  # Entradas locais; não versionar GeoPackages/CSVs brutos grandes
│   ├── base/                 # Camadas vetoriais simplificadas (< 4 MB total) geradas por prepare_base_layers.py
│   └── live/                 # Saídas leves dos GitHub Actions (GeoJSON, JSON, WebP) + pasta goes19/
├── scripts/
│   ├── prepare_base_layers.py
│   ├── etl_polo.py
│   ├── etl_fishnet_anomalia.py
│   ├── etl_caminhos_fumaca.py
│   ├── etl_goes19.py
│   └── requirements.txt
└── .github/
    └── workflows/
        ├── update_polo_main.yml
        └── update_goes19_loop.yml
```

---

## 3. CONTRATOS DE DADOS (SCHEMAS ENTRE BACK-END E FRONT-END)

Garanta rigorosa consistência de chaves entre os scripts Python e os módulos JavaScript:

1. **`data/live/focos_{6h,12h,24h,3d,7d,15d,30d,90d}.geojson` (`EPSG:4326`):**
   - `properties`: `id`, `satellite` (`NOAA-20` | `NOAA-21`), `acq_datetime_utc`, `frp`, `risco_fogo`, `dia_sem_chuva`, `precipitacao_mm` (nulos quando ausentes), `areas` com listas de IDs de estados, municípios, UCs e TIs. `territorios_focos.json` fornece os nomes correspondentes. Não incluir `confidence`.
   - A pedido do usuário, selecionar uma ou mais áreas **de um único tipo por vez**. O total da seleção é a união das detecções, contando cada foco uma única vez mesmo quando pertence a várias áreas. Contagens individuais por área continuam independentes; não há classificação exclusiva nem prioridade entre UC e TI e não se devem somar contagens sobrepostas.
2. **`data/live/areas_prioritarias.geojson` e `data/live/situacoes_6h.geojson` (`EPSG:4326`):**
   - `properties`: `id`, `tipo` (`AREA_PRIORITARIA_7D` | `SITUACAO_CRITICA_6H`), `score_max`, `nfocos`, `area_ha` (calculada em `EPSG:5880`), `lat_dms`, `lon_dms`, `lat`, `lon`, `uf`, `municipio`, `jurisdicao_predominante`.
3. **`data/live/anomalia_hex_5km.geojson` (`EPSG:4326`):**
   - `properties`: `hex_id` (`q_r`), `uf`, `municipio`, `uso_predominante`, `fundiario_predominante`, `focos_atual_noaa20`, `media_10a_ref`, `sensor_ref_periodo`, `baseline_years_count`, `baseline_years`, `baseline_missing_years`, `desvio_abs`, `desvio_pct`, `pm25_dias_acima_15`, `pm25_max_dias_consecutivos`, `pm25_sampling_method` (`centroide`) e `pm25_source_scale_m` (resolução nativa). Campos territoriais/fundiários e de PM2.5 ficam nulos até suas etapas de enriquecimento correspondentes.
   - Manter o fishnet e todos os produtos derivados na dimensão de 5 km. Para PM2.5, amostrar o valor CAMS no centroide de cada hexágono e associá-lo ao polígono; não calcular média zonal por hexágono. Pixels CAMS podem cobrir vários centroides: não apresentar essa amostragem como resolução observacional de 5 km.
4. **`data/live/estatisticas_hibridas.json`:**
   - Hierarquia indexada por `amazonia_legal`, `estados[CD_UF]` e `municipios[CD_MUN]`, contendo:
     - `monitor_fogo_area_queimada_ha`: série histórica mensal plurianual (API MapBiomas Monitor do Fogo) + rankings (`pior_mes`, `pior_ano`, `acumulado_anual`);
     - `viirs_serie_referencia`: contagem mensal (`Jan`–`Dez`) e diária do ano corrente, com `NPP-375` até 2019 e `NOAA-20` desde 2020, somente no intervalo local 10:00–22:00; incluir metadados da época/sensor e não inserir NOAA-21 nesta série;
     - Contagens de focos por estado, município, UC ou TI selecionado; as áreas sobrepostas devem ser contadas independentemente, sem impor jurisdição exclusiva.
5. **`data/live/caminhos_fumaca_manifest.json`:**
   - `{ "updated_utc": "...", "bounds": [[south, west], [north, east]], "layers": { "3d": "./data/live/caminhos_fumaca_3d.webp", "7d": "./data/live/caminhos_fumaca_7d.webp" }, "palette": [...], "min_pct": 5, "max_pct": 50 }`.
6. **`data/live/goes19_manifest.json`:**
   - `{ "updated_utc": "...", "bounds": [[south, west], [north, east]], "windows": { "3h": [{ "timestamp_utc": "...", "ch07": "./data/live/goes19/...", "ch13": "...", "rgb": "..." }], "72h": [...] } }`.

---

## 4. ESPECIFICAÇÃO DOS PIPELINES PYTHON E GITHUB ACTIONS

### A. Pré-Processamento da Base Territorial (`scripts/prepare_base_layers.py`)
- Aceitar as quatro fontes separadas em `data/raw/` (`estados.gpkg`, `municipios.gpkg`, `unidades_conservacao.gpkg`, `terras_indigenas.gpkg`) ou um único GeoPackage com camadas equivalentes. Verificar CRS, campos, geometrias vazias/inválidas e a abrangência antes de processar.
- Confirmar as nove UFs (`AC`, `AM`, `AP`, `MA`, `MT`, `PA`, `RO`, `RR`, `TO`) na camada `estados`; dissolvê-las para formar o limite da Amazônia Legal e recortar municípios, UCs e TIs por esse limite. Preservar a esfera administrativa das UCs (`Federal`, `Estadual`, `Municipal`).
- Para as fontes entregues em `EPSG:4674`, manter o original em `data/raw/` e reprojetar as cópias de trabalho conforme a operação; simplificar apenas as saídas web e salvar `estados.geojson`, `municipios.geojson`, `ucs.geojson` e `tis.geojson` em `EPSG:4326`.
- Executar `python scripts/prepare_base_layers.py` para validar as quatro fontes, gerar `data/cache/territorios_recortados.gpkg` em EPSG:5880 e as cópias web em `data/base/`. Uma fonte combinada pode ser informada por `--input-gpkg`, com camadas de mesmos nomes. Os originais não são modificados; os arquivos gerados não são versionados automaticamente.
- A tolerância de simplificação web inicial é 100 m (`--simplify-m`); quando uma feição apresenta alteração relativa de área superior a 1% ou diferença simétrica superior a 5%, preserva-se sua geometria original. Esses limites são salvaguardas aproximadas antes da serialização, não uma garantia de precisão cartográfica; áreas em EPSG:5880 não são equivalentes. O relatório `data/base/metadata.json` registra tamanho, tolerância e perdas por camada. As cópias simplificadas são somente para visualização, não para classificação espacial nem cálculo de área.
- Com os GeoPackages fornecidos, as quatro camadas web somaram 19.540.114 bytes, acima da meta de 4 MB; não aumentar a simplificação apenas para atingir a meta sem avaliar feições pequenas. Estados e municípios simplificados são publicados para visualização; UCs e TIs ainda não têm limites exibidos. As análises espaciais devem usar o GeoPackage recortado sem simplificação.

### B. Workflow Principal (`update_polo_main.yml`)
- **Cron:** **`30 8 * * *`** (08:30 UTC / 04:30 AMT) e **`0 20 * * *`** (20:00 UTC / 16:00 AMT) + `workflow_dispatch`.
- **Autenticação GEE:** Ler opcionalmente o secret `GEE_SERVICE_ACCOUNT_JSON` (`ee.ServiceAccountCredentials`). Se a autenticação ou uma fonte estiver indisponível, sinalizar a camada como indisponível; nunca publicar valores sintéticos como se fossem resultados reais.

1. **`scripts/etl_polo.py`:**
   - Ingerir os dados públicos do INPE BDQueimadas, combinando os arquivos diários e os de 10 minutos. Se a interface de obtenção oferecer filtro espacial, solicitar apenas a área coberta pelo GeoPackage; caso contrário, aplicar o filtro pelo retângulo envolvente e depois pelo polígono exato, antes de persistir qualquer dado derivado. Filtrar a lista permitida de satélites NOAA-20/21 nos produtos operacionais. Os arquivos de 10 minutos podem não trazer FRP; nesse caso manter `frp: null`. Não solicitar nem fabricar `confidence`.
   - Para estatística histórica/anomalia, filtrar `NPP-375` até 2019-12-31 e NOAA-20 desde 2020-01-01. Aplicar a janela local 10:00–22:00 em `America/Manaus` após converter `DataHora` de UTC/GMT. Validar cobertura diária e registrar lacunas sem substituir sensores silenciosamente.
   - Processar os arquivos anuais grandes em chunks, recortar para a Amazônia Legal antes de gerar saídas e manter os CSVs brutos fora do repositório público. Não fazer upload do arquivo anual de centenas de MB ao GitHub.
   - Reprojetar focos e camadas territoriais para **`EPSG:5880`**, executar `sjoin` com Amazônia Legal, Municípios, UCs (preservando `UC_Esfera`: `Federal`, `Estadual`, `Municipal`) e TIs.
   - **Áreas Prioritárias (7d, NOAA-20 + NOAA-21 em `EPSG:5880`):** Kernel (`RADIUS_M ≈ 22000` m, `PIXEL_SIZE_M ≈ 850` m), isolinhas `SCORE` (intervalo `0.5`), limiar dinâmico `SCORE > mean*(mean/median)` (ou `>= 30`), poligonização (`CORE`), área em hectares (`EPSG:5880`), centroide DMS e filtro `NFocos > 25`.
   - **Situações Críticas (últimas 6h, NOAA-20 + NOAA-21 em `EPSG:5880`):** Kernel fino (`RADIUS_M ≈ 2200` m, `PIXEL_SIZE_M ≈ 275` m), limiar dinâmico, poligonização (`CORE24`), área em hectares (`EPSG:5880`), centroide DMS e filtro `NFocos >= 5`.
   - **Estatísticas Híbridas (`estatisticas_hibridas.json`):** Consultar API pública do **MapBiomas Monitor do Fogo** (`https://plataforma.monitorfogo.mapbiomas.org/api/`) para área queimada mensal (ha) com cache local de segurança; calcular a série de referência com `NPP-375` até 2019 e NOAA-20 desde 2020, no intervalo local 10:00–22:00, sem NOAA-21; permitir consultas independentes por território sem impor categorias mutuamente exclusivas.
   - A versão operacional usa `scripts/etl_focos_operacionais.py`: baixa 31 datas UTC diárias e 73 arquivos de 10 minutos, além dos meses necessários ao trecho de 30 a 90 dias, para produzir oito janelas móveis com o mesmo fim (início exclusivo, fim inclusivo). O trecho mais antigo vem dos CSVs mensais; o recente usa diários e arquivos de 10 minutos, sem sobrepor os trechos. Recorta pelo limite e verifica interseção com cada território não simplificado. Registros de 10 minutos e diários só são conciliados quando sensor, horário e coordenadas coincidem exatamente; nesse caso prevalecem ID e atributos diários. Diferenças de precisão ou revisões podem impedir a correspondência e causar duplicação. Para registros recentes sem ID é derivado um hash; FRP e demais atributos ausentes permanecem nulos.
   - Todas as janelas são **provisórias**: arquivos diários do dia corrente são parciais, dados podem chegar com atraso ou ser revisados, e arquivos presentes não comprovam completude. O horário final UTC, as fontes e o caráter provisório são publicados nos metadados; ausência de detecção não demonstra ausência de fogo. Contagens de áreas sobrepostas são independentes. O mapa inicia com estados e estatísticas, permite navegar até municípios e filtrar por período, satélite e uma ou mais áreas do mesmo tipo. No modo de focos, o cabeçalho oferece seleção múltipla pesquisável de estados, municípios, UCs e TIs; os menus do estado e do município listam os municípios daquele estado. O total conjunto não duplica focos em áreas sobrepostas. As cores classificam idades sem sobreposição: menos de 6h, 6–12h, 12–24h, 1–3d, 3–7d, 7–15d, 15–30d e 30–90d; o limite inferior da idade é inclusivo e o superior exclusivo. A idade é calculada em relação ao fim da atualização. Ctrl + clique ou o botão de faixa isolam a faixa, inclusive nas estatísticas; o clique normal retorna ao período acumulado.
   - No modo de focos, desenhar os pontos acima dos limites territoriais; um clique normal próximo de um foco visível abre seus detalhes antes de selecionar o território, em qualquer zoom. Shift + clique continua adicionando territórios à seleção.
   - Exibir nos botões as contagens acumuladas dos respectivos períodos, por satélite e união territorial selecionados, sem duplicar focos em áreas sobrepostas. As contagens permanecem acumuladas quando uma faixa é isolada e usam um agregado por faixas para evitar baixar os dados completos de 90 dias apenas para contá-los. Mostrar indisponibilidade quando o agregado falhar ou não corresponder ao horário dos dados no mapa.
   - Após o ranking territorial, exibir cinco tendências (24h, 3, 7, 15 e 30 dias) e barras dos últimos 30 dias completos em UTC, com linha de média móvel e tabela acessível; a distribuição mensal vem em seguida. A legenda de idade da detecção fica na base do mapa no modo de focos. As janelas de dias comparam médias de dois períodos completos consecutivos; até ±15% é estabilidade, e base zero com valor atual positivo é "Novo". O agregado diário cobre 60 dias, excluindo o dia UTC incompleto. O agregado de 24h compara `[fim-24h, fim]` com `[fim-48h, fim-24h)`, mantendo os pertencimentos territoriais; no limite exato de 24h, pode diferir do botão do mapa, cujo início é exclusivo. Em 24h, destacar o último dia completo e traçar a média de 3 dias, esclarecendo que não são as 24h móveis. Respeitar satélites e união territorial; sinalizar dados indisponíveis ou incompatíveis e limitações de cobertura das fontes.
   - A distribuição mensal operacional cobre o ano corrente em UTC até o mesmo fim da atualização, usando os CSVs mensais anteriores aos últimos 90 dias e os mesmos registros conciliados das janelas recentes. O produto `focos_mensais.json` agrega por mês, satélite e conjunto de pertencimentos territoriais, permitindo a união sem duplicar focos em UCs ou TIs sobrepostas. A série respeita o satélite e o recorte, mas não o período móvel do mapa. Estatísticas territoriais exibem cartões clicáveis para selecionar NOAA-20, NOAA-21 ou ambos no cartão de total em largura dupla; o total respeita o filtro, e um sensor não selecionado aparece como indisponível, não zero. A lista territorial mostra somente os itens selecionados, exceto quando um único estado está aberto para navegar pelos municípios; Shift + clique no mapa adiciona estados ou municípios do mesmo tipo. O ranking exibe posição, número de territórios e focos únicos, percentual de cada território sobre o total único da seleção e barra proporcional ao maior valor. Com seleção sem focos, o percentual é indisponível; áreas sobrepostas podem somar mais de 100%.
   - Comparar cada mês UTC do ano corrente com a média dos mesmos meses completos locais nos dez anos anteriores, usando a série de referência NPP-375/NOAA-20 das 10h às 22h de Manaus e a mesma união territorial, independentemente do satélite operacional escolhido. Para cada mês, incluir somente anos cujas fontes declaram os dias UTC necessários e contêm registros do sensor de referência em cada dia local; informar o número e os anos efetivamente usados, sem tratar lacunas como zero. Registros diários não comprovam cobertura integral. Exibir os 12 meses com barras pareadas na mesma escala; meses futuros ficam indisponíveis e o mês corrente é parcial. Mostrar a média arredondada com asterisco se houver menos de dez anos, ou indisponibilidade sem anos elegíveis. Comparar a contagem com o mês anterior e com a média não arredondada; cores interpoladas indicam queda em verde, neutralidade entre −15% e +15%, e aumento de amarelo a vermelho. Base anterior zero com contagem positiva é "Novo", zero contra zero é 0%, e janeiro não tem comparação anterior. Sinalizar que a média não é diretamente equivalente à contagem corrente de 24h UTC e satélites operacionais, e que o mês parcial é comparado a períodos completos. Agregados históricos anuais são armazenados em `polo-focos-referencia-v2`, vinculados à geometria territorial; no início de um novo ano, gerar o ano anterior a partir dos CSVs mensais do INPE e do arquivo diário do primeiro dia UTC seguinte; se este retornar 404, usar o CSV mensal de janeiro seguinte, quando disponível.
   - Ao escolher mais de um estado, os municípios de todos eles permanecem visíveis mesmo durante a seleção de municípios de diferentes estados. Ao abrir UCs ou TIs no menu, todos os limites disponíveis dessa categoria são exibidos; a seleção é destacada, e o mapa pode selecionar áreas pelo limite. Os limites exibidos são simplificados e não substituem as geometrias completas usadas nas estatísticas.
   - A atualização operacional ocorre às 08:30 e 20:00 UTC e após a atualização diária da anomalia às 12:00 UTC. Os polígonos derivados mínimos em EPSG:5880 são disponibilizados na release pública `polo-territorios-v1`, fora do Git; GeoPackages e CSVs originais não são publicados. Se uma fonte ou geometria falhar, o deploy falha e a página anterior permanece disponível com seu horário.
   - A publicação deve ocorrer quando a preparação dos focos terminar com sucesso, inclusive nos agendamentos que pulam a atualização da anomalia. As janelas terminam no horário final dos dados publicados; após 13 horas sem atualização, avisar que o período não termina no horário atual.

2. **`scripts/etl_fishnet_anomalia.py`:**
   - Ingerir os CSVs BDQueimadas pelos cabeçalhos reais (`DataHora`, `Satelite`, `Latitude`, `Longitude`); não exigir nem propagar campos legados DBSCAN como `R_lapsetime`, `Lapsetime` ou `CLUSTER_ID`. Processar em chunks, aplicar primeiro um filtro espacial barato pelo bounding box e depois a inclusão exata no polígono do GeoPackage; gravar somente produtos recortados/agregados e manter os arquivos-fonte fora do repositório. Quando a fonte permitir consulta espacial prévia, preferir esse filtro para reduzir o volume transferido.
   - Exigir nomes de arquivo que declarem o intervalo UTC inclusivo (`AAAA-MM-DD_AAAA-MM-DD`) e rejeitar intervalos sobrepostos para evitar dupla contagem. Confirmar se o intervalo declarado cobre as datas UTC necessárias à janela local antes de considerar um período completo; documentar que essa checagem não comprova disponibilidade diária dentro do arquivo.
   - Gerar a grade axial em **`EPSG:5880`**, com `RADIUS = 2500.0` m e hexágonos completos de 5 km. Contabilizar apenas os focos que caem dentro do território, sem deformar os polígonos hexagonais na borda. A camada territorial deve ser fornecida como polígono da Amazônia Legal ou GeoPackage com camada `estados` e coluna de UF/código.
   - **Anomalia de Focos:** Comparar o período local informado para o ano-alvo com o mesmo intervalo de calendário nos dez anos anteriores. Usar `NPP-375` até 2019 e NOAA-20 desde 2020, das 10:00 inclusiva às 22:00 exclusiva em `America/Manaus`; não incluir NOAA-21. Usar somente anos com cobertura declarada completa, informar `baseline_years_count` e listar anos ausentes; não contar lacunas como zero nem dividir por dez quando faltarem anos. Se não houver ano completo, deixar média e anomalia nulas.
   - Para atualização incremental, manter contagens por data local e hexágono, com fontes auditáveis e sem sobreposição UTC; publicar janelas fixas de **1, 3, 7, 15 e 30 dias** completos. Disponibilizar a geometria uma vez e os valores por janela separadamente; não enviar os CSVs brutos ao repositório. A base agregada deverá ser persistida nas Releases públicas do GitHub após validação de tamanho e configuração do repositório.
   - A implementação incremental usa `scripts/incremental_fishnet.py` e `scripts/fetch_bdqueimadas_daily.py`. A geometria é exportada uma vez em `anomalia_hex_5km_grid.geojson`; cada JSON de período informa `fields`, `default_values` e `values_by_hex_id`. Valores ausentes no mapa usam explicitamente `default_values`; referências históricas e lacunas estão nos metadados de cada JSON.
   - O workflow `.github/workflows/anomalia-diaria.yml` é agendado para 12:00 UTC e só funciona após publicar uma release inicial pública `polo-data-*` como mais recente, com `fishnet_diario.sqlite.gz` e `territory.gpkg` (limite dissolvido derivado em EPSG:5880). Ele baixa apenas dias UTC encerrados, revalida os três dias diários mais recentes, usa como fim local a data UTC atual menos dois dias e publica uma release completa por execução. Releases antigas não são removidas automaticamente; definir uma política de retenção antes de acumular muitas versões. O workflow requer permissão de escrita em conteúdo e uma execução manual de verificação.
   - O último dia de um CSV acumulado potencialmente parcial deve ser excluído ao inicializar a base (`import --trim-final-utc-day`) e depois substituído pelo arquivo diário fechado oficial. O INPE mantém apenas um histórico limitado de arquivos diários; se houver atraso além da retenção ou resposta inválida, a atualização deve falhar e exigir reposição, nunca preencher lacunas como zero. Cobertura por nome de arquivo não comprova disponibilidade diária do sensor e não dispensa auditoria de lacunas dentro dos arquivos.
   - A interface web mostra a anomalia e, independentemente, os focos operacionais. Para a anomalia, carrega o JSON de cada período do mesmo domínio do GitHub Pages e reconstrói no navegador os hexágonos de lado 2.500 m em EPSG:5880 a partir de `hex_id`; não precisa baixar a grade GeoJSON de ~99 MB. Desenha apenas hexágonos que tenham focos atuais ou na média, a partir do zoom 6; células sem cor não indicam ausência de fogo fora da área. O hexágono visível tem prioridade no clique e no duplo clique, sem acionar camadas inferiores ou zoom; cliques fora da grade preservam as demais interações. O hexágono selecionado é destacado. A navegação territorial também está disponível na anomalia para enquadrar estados, municípios, UCs e TIs, inclusive seleções múltiplas, sem filtrar ou alterar a fishnet ou sua seleção. Ao entrar pela primeira vez na anomalia, parte do contexto territorial dos focos; depois cada análise mantém sua própria seleção. PM2.5 e as demais análises ainda não estão disponíveis.
   - O workflow também publica o site e os cinco JSONs relativos em GitHub Pages, depois de publicar a release. A release preserva a grade GeoJSON integral para compatibilidade, por isso o ganho de tráfego da interface ainda não reduz o tamanho das releases diárias. A interface depende de Leaflet, proj4js e blocos do mapa de base Esri disponíveis externamente; comunicar falhas, sem fabricar dados.
   - Ao alterar o formato dos dados ou um módulo JavaScript, atualizar a versão na URL de cada importação afetada e, sucessivamente, na URL do módulo de entrada em `index.html`, para evitar combinações com código antigo em cache. Páginas já abertas podem precisar de recarga completa.
   - **Exposição a PM2.5 (etapa separada):** Manter a grade de 5 km. Para cada imagem diária CAMS (`ECMWF/CAMS/NRT`), consultar o valor no centroide dos hexágonos usando amostragem de pontos em lote; **não** executar média zonal (`mean`) por polígono nem chamadas client-side individuais por hexágono. Usar projeção/escala nativas do raster e registrar `pm25_sampling_method: centroide` e a escala de origem (~44,5 km). Calcular `pm25_dias_acima_15` e `pm25_max_dias_consecutivos` sobre essa série. Não apresentar o produto como medição de 5 km nem avaliação de conformidade legal.

3. **`scripts/etl_caminhos_fumaca.py`:**
   - Replicar `CAMS_smoke_caminhos_pyqgis_gee.py` no GEE para duas janelas móveis (**3 dias** e **7 dias**): `ECMWF/CAMS/NRT` (`model_forecast_hour < 12`, `STEP_H = 3` h), soma `organic_matter_aerosol_optical_depth_at_550nm_surface` + `black_carbon_aerosol_optical_depth_at_550nm_surface`, reamostragem `bicubic` + gaussiana (`radius=1, sigma=0.5`), subtração da mediana (`USAR_EXCESSO = True`), frequência percentual acima de `0.15`, transparência `< 5%` e paleta espectral. A resolução de saída não deve ser apresentada como resolução nativa nem como trajetória observada de fumaça. Exportar `caminhos_fumaca_3d.webp` e `caminhos_fumaca_7d.webp`.

### C. Workflow Geoestacionário GOES-19 (`update_goes19_loop.yml`)
- **Cron:** **`*/15 * * * *`** + `workflow_dispatch` (bucket público AWS S3 `noaa-goes19`, sem credenciais).
- **`scripts/etl_goes19.py`:** Recortar para Amazônia Legal e exportar imagens **WebP** leves (~60–90 KB) para 3 produtos independentes: **Canal 7 (3,9 µm — anomalia térmica vespertina 15h–18h)**, **Banda 13 (10,3 µm — temperatura de topo de nuvem, não precipitação direta)** e **Falso RGB (nuvens/fumaça)**, mantendo duas janelas deslizantes (`< 20 MB` total): **`3h`** (passos de 10 min, 18 frames/produto) e **`72h`** (passos de 1h, 72 frames/produto).

---

## 5. FRONT-END WEBGIS, UX HÍBRIDA E EXPORTAÇÃO GEOPDF

1. **Identidade Visual & PWA:**
   - **Dark Mode Nativo** em toda a interface, gráficos e mapa base (CartoDB Dark Matter / Esri Dark Gray + satélite).
   - `manifest.json` e `service-worker.js` configurados com `./assets/img/icon.png` e `./assets/img/LOGO.png`.
2. **Fuso Horário Dinâmico (`assets/js/timezone.js`):**
   - Detectar automaticamente o fuso do dispositivo (`Intl.DateTimeFormat().resolvedOptions().timeZone`, sincronizável com GPS e fallback `America/Manaus`) e exibir **UTC + Horário Local convertido** em todos os timestamps.
3. **Navegação Híbrida & Drill-Down Hierárquico (`assets/js/drilldown_ui.js`):**
   - **Smartphone:** Barra fixa inferior (`Mapa`, `Análises & Histórico`, `Exportar GeoPDF`). Na aba `Mapa` (100% tela), tocar em um **Estado** (ex: Amazonas ou Mato Grosso) destaca o polígono, aplica `fitBounds` e sobe a **mini gaveta inferior (*Bottom Sheet* recolhido)** com os KPIs estaduais. Tocar em um **Município**, **UC**, **TI**, **Hexágono 5 km** ou **Área Prioritária** atualiza a mini gaveta instantaneamente. Permitir seleção de áreas do mesmo tipo, sem segmentação exclusiva por esfera. Arrastar a gaveta para cima abre o painel analítico completo contextualizado no recorte ativo. Incluir *breadcrumb* para subir de nível (`Amazônia Legal` ← `Estado` ← `Município`).
   - **Desktop:** Mapa principal + painel lateral retrátil sincronizado com a mesma hierarquia.
4. **Gerenciador de Camadas Independentes (Toggle + Opacidade):**
   - **Focos VIIRS:** Filtro por satélite (`NOAA-20`, `NOAA-21`, `Ambos`), janela (`6h`, `12h`, `24h`, `3d`, `7d`, `15d`, `30d`, `90d`) e seleção de um ou mais estados, municípios, UCs ou TIs, um tipo por vez.
   - **Áreas Prioritárias (7d) & Situações Críticas (6h):** Polígonos `CORE`/`CORE24` clicáveis com lista de acesso rápido.
   - **Grade Hexagonal 5 km (Fishnet):** Seletor de métrica: *(1) Anomalia da série de referência NPP-375/NOAA-20*, *(2) Dias com PM2.5 no centroide acima do limiar configurado* e *(3) Máximo de dias consecutivos acima do limiar no centroide*. Exibir a resolução nativa do CAMS e uma nota de que o indicador não é medição em escala de 5 km nem avaliação de conformidade.
   - **Caminhos da Fumaça (CAMS OM+BC):** Toggle próprio com seletor **`3 dias`** / **`7 dias`**.
   - **GOES-19:** Toggles independentes para **Canal 7**, **Banda 13 (temperatura de topo de nuvem; não é precipitação direta)** e **Falso RGB** + player flutuante com seletor **`3h (10 min)`** / **`72h (1h)`**, **Play/Pause**, velocidade (`1x`, `2x`, `4x`) e *lazy loading*.
   - **Atmosfera e Meteorologia:** Camada PM2.5 do CAMS identificada como produto modelado, além de campo de ventos e variáveis meteorológicas do Open-Meteo.
   - **Limites Territoriais:** Estados, Municípios, UCs (estilizadas por esfera: Federal, Estadual, Municipal) e TIs.
5. **Exportação Obrigatória de GeoPDF (`assets/js/geopdf_export.js`):**
   - Gerar **Boletim Cartográfico GeoPDF** diretamente no navegador com dicionário **ISO 32000 / OGC GeoPDF (`VP` / `Measure` / `GPTS` / `LPTS`)** compatível com QGIS e Avenza Maps, incluindo: mapa atual georreferenciado, cabeçalho `./assets/img/LOGO.png`, recorte ativo, data/hora local e UTC, legenda das camadas ativas e tabela completa com focos segmentados por esfera administrativa, desvios hexagonais, indicadores PM2.5 amostrados no centroide e área queimada (Monitor do Fogo). Identificar o limiar e não apresentar o produto CAMS como medição de 5 km ou avaliação de conformidade.

---

## 6. PLANO DE EXECUÇÃO SEQUENCIAL NO VSCODE (4 FASES)

Execute de forma organizada e completa sem deixar arquivos incompletos ou *placeholders*:

- **Fase 1 — Inspeção & Scaffolding:** Inspecione apenas os arquivos legados que realmente existem (`POLO.py`, `Fishnet.py`, `CAMS_smoke_caminhos_pyqgis_gee.py`, `Count_consecutivedays_map.js`, `icon.png`, `LOGO.png`). Crie a estrutura de pastas. Não fabrique dados geográficos ou observações de fallback: quando as camadas reais ainda não existirem, a interface deve indicar claramente que os dados estão indisponíveis e listar os insumos necessários. Não versionar o CSV anual de 633 MB nem GeoPackages brutos grandes.
- **Fase 2 — Back-end Geoespacial (`EPSG:5880`) & Workflows:** Implemente `prepare_base_layers.py`, `etl_polo.py`, `etl_fishnet_anomalia.py`, `etl_caminhos_fumaca.py`, `etl_goes19.py`, `requirements.txt` e os dois workflows em `.github/workflows/`.
- **Fase 3 — Front-end WebGIS, PWA & GeoPDF:** Implemente `index.html`, `manifest.json`, `service-worker.js`, `assets/css/style.css` e todos os 8 módulos JS em `assets/js/`, validando que 100% dos caminhos são relativos (`./`).
- **Fase 4 — Documentação & Publicação no GitHub (`github.io`):**
  1. Gere `ARCHITECTURE.md` e o guia passo a passo completo **`DEPLOY_GITHUB_PAGES.md`** (cobrindo: preparo do `.gpkg`, publicação no GitHub, ativação do GitHub Pages na branch `main / (root)`, liberação de `Read and write permissions` para os Workflows, configuração do secret `GEE_SERVICE_ACCOUNT_JSON` e disparo manual na aba Actions).
  2. Verifique no terminal se `git` e `gh` estão autenticados na mesma conta GitHub do Copilot; se estiverem, inicialize o repositório (`git init -b main`), crie o repositório remoto (`gh repo create web-polo --public --source=. --remote=origin --push`), configure permissões de Actions e ative o GitHub Pages automaticamente.
