<div align="center">
  <img src="./POLOAMAZONIA_LOGO.png" alt="Logotipo POLO Amazônia" width="720">
  <p>
    <img src="./POLOAMAZONIA_ICON.png" alt="Símbolo do POLO Amazônia" width="88">
  </p>
  <p><strong>Plataforma WebGIS para acompanhar focos de calor e outros dados de observação da Amazônia Legal.</strong></p>
  <p><a href="https://newton787.github.io/polo-amazonia/">Acessar o POLO Amazônia</a></p>
</div>

O POLO começou como um plugin de QGIS e evoluiu para uma aplicação web
responsiva. O mapa permite explorar dados por estado, município, Unidade de
Conservação e Terra Indígena.

## O que você encontra

- **Focos de calor:** registros do INPE BDQueimadas dos satélites NOAA-20 e
  NOAA-21, com filtros por janela temporal e território.
- **Anomalias térmicas:** observações GOES-19 para acompanhar agrupamentos de
  anomalias; não são a mesma coisa que focos individuais.
- **Áreas prioritárias:** áreas experimentais de atenção com séries de sete dias,
  tendência recente e cruzamentos com estados, municípios, UCs e TIs.
- **Distribuição espacial:** visualização experimental de padrões de focos.
- **Camadas de contexto:** imagens de satélite, limites territoriais e previsão
  de vento.

## Como interpretar

Os focos de calor são detecções de satélite, não uma contagem de incêndios.
Nuvens, passagens orbitais, cobertura e atrasos podem afetar os registros;
ausência de detecções não comprova ausência de fogo.

Áreas prioritárias e anomalias térmicas têm finalidades diferentes. As áreas
prioritárias são experimentais e não representam perímetros de incêndio ou área
queimada. Áreas sobrepostas podem aparecer em mais de um território; as séries
de cada área referem-se ao envoltório completo, mesmo quando o filtro territorial
é mais específico. Os produtos não são validados para despacho operacional.

## Dados e atualização

Os dados são preparados por pipelines Python no GitHub Actions e publicados com
o GitHub Pages. O workflow **ADNAX** atualiza os produtos diários e as áreas
prioritárias. O workflow **Atualizar anomalia térmica** atualiza a camada
GOES-19 e a previsão de vento.

As fontes incluem INPE BDQueimadas, NOAA GOES-19 e GFS, e mosaicos de satélite do
NASA GIBS. Datas, períodos, fontes e avisos de atualização são apresentados na
interface. A disponibilidade e a frequência podem variar entre produtos.

## Tecnologias

- Interface estática em HTML, CSS e JavaScript, com Leaflet e Chart.js.
- Processamento geoespacial em Python com GeoPandas, Shapely, Rasterio e PyProj.
- Publicação no GitHub Pages e automação no GitHub Actions.

## Executar localmente

Para abrir a interface pela raiz do projeto:

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

Depois, acesse <http://127.0.0.1:8000/>. A aplicação usa caminhos relativos e
precisa dos arquivos de dados em `data/live/`; essa pasta é gerada pelos
pipelines e não é versionada. A interface também carrega bibliotecas externas
por CDN, então o navegador precisa de acesso à internet. Sem os arquivos locais,
algumas análises exibirão o estado de dados indisponíveis.

Para instalar as dependências dos processos Python:

```powershell
python -m pip install -r requirements.txt
```

Os scripts de processamento também dependem das fontes e dos limites
territoriais apropriados, descritos nas opções de cada ferramenta.

## Testes

Os testes Python podem ser executados com:

```powershell
python -m pytest
```

Os testes de interface são páginas HTML em `tests/`; abra-as por um servidor
local para executá-los no navegador.

## Estrutura do repositório

- `index.html`, `assets/`: aplicação web e recursos visuais.
- `scripts/`, `tools/`: ingestão, processamento e preparação dos dados.
- `.github/workflows/`: atualização e publicação automatizadas.
- `tests/`: testes Python e páginas de teste da interface.
- `DESIGN_SYSTEM.md`: padrões visuais e interpretação dos produtos.
