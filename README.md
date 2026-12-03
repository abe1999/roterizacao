# Rota de Entregas

App web (PWA) que lê a planilha de rota da Shopee (SPX) em `.xlsx`, agrupa pacotes do mesmo endereço em uma parada e sugere a melhor ordem de entrega. Roda 100% no navegador: nenhum dado sai do aparelho.

## Como publicar no GitHub Pages

1. Crie um repositório novo no GitHub (ex.: `rota-entregas`).
2. Envie todos os arquivos desta pasta para a raiz do repositório (pelo site: **Add file → Upload files**; ou por `git push`).
3. No repositório: **Settings → Pages → Build and deployment → Source: Deploy from a branch**, escolha a branch `main` e a pasta `/ (root)`, e salve.
4. Em 1 a 2 minutos o app fica em `https://SEU-USUARIO.github.io/rota-entregas/`.
5. No celular, abra o link no Chrome e use **Instalar no celular** (ou o menu do navegador → _Adicionar à tela inicial_).

> O GPS e a instalação só funcionam em HTTPS, que o GitHub Pages já fornece.

## Recursos

- **Agora:** cartão com a parada atual, botão grande de navegar (Waze ou Google Maps), Entregue e Não entreguei (com motivo).
- **Ajustes:** abrir a próxima navegação ao entregar, modo motorista (letras grandes), voltar ao início, tempo por parada e horário de saída.
- **Por parada:** urgente, janela de horário (depois das / até), Melhor encaixe, mover para o nº, ligar e WhatsApp quando houver telefone.
- **Alertas:** endereços longe da rua mais próxima ou fora do bairro aparecem com ⚠.
- **Aprendizado:** quando você move uma parada na mão, o app guarda o ajuste e usa nas próximas rotas com os mesmos endereços.
- **Resumo do dia:** entregues, não entregues por motivo, ritmo e histórico dos últimos dias.

## Como funciona

- **Leitura:** colunas `Destination Address`, `Bairro`, `City`, `Zipcode/Postal code`, `SPX TN`, `Latitude`, `Longitude`.
- **Paradas:** pacotes com a mesma rua e número viram uma parada só.
- **Otimização:** vizinho mais próximo + 2-opt + or-opt (caminho aberto, sem voltar ao início), usando **tempos de viagem pelas ruas reais** (OSRM, dados do OpenStreetMap). Isso respeita mão única. A matriz de tempos fica guardada no aparelho; se o servidor estiver fora do ar, o app usa uma estimativa em linha reta e avisa.
- **Início:** arraste o marcador verde ou use _Usar minha localização_.
- **Entregas:** _Entregue_ marca a parada; _Reotimizar restantes_ recalcula só o que falta a partir da última entrega.
- **Navegação:** botões abrem o Waze ou o Google Maps na parada.
- **Offline:** depois do primeiro acesso o app abre sem internet, e os trechos de mapa já vistos ficam guardados.

## Atualizando o app

Sempre que mudar algum arquivo, aumente o número em `VERSION` no `sw.js` (ex.: `rota-v2`), senão o celular continua usando a versão antiga guardada.

## Avisos

- **Mapa:** usa os mapas públicos do OpenStreetMap, que têm [política de uso](https://operations.osmfoundation.org/policies/tiles/) para uso leve. Se o app crescer, troque o endereço do mapa em `app.js` por um provedor próprio (MapTiler, Stadia, etc.).
- **Dados pessoais:** a planilha tem nome e telefone de clientes. O app só guarda no aparelho (localStorage) a ordem e o que foi entregue. Não publique planilhas reais no repositório.
- **OSRM:** o app usa o servidor público de demonstração (`router.project-osrm.org`), indicado só para uso leve e sem garantia de disponibilidade. Se o app crescer, troque a constante `OSRM` no topo do `app.js` por um servidor próprio ou pelo OpenRouteService.
- **Qualidade do mapa:** a precisão da mão única depende de como as ruas da sua cidade estão cadastradas no OpenStreetMap.

## Próximos passos possíveis

1. Botão "Navegar para a próxima parada".
2. Leitura da etiqueta por câmera (OCR / código de barras).
3. Login e cobrança do acesso (aí sim entraria um backend como Supabase).
