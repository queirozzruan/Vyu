# Vyu v2

Leitor desktop local em Tauri v2 para CBZ, CBR e PDF. A biblioteca agrupa os quadrinhos por pasta, guarda favoritos, recentes e progresso e permite retomar a leitura.

## Executar

Instale Node.js 24 LTS, Rust estável e os [pré-requisitos do Tauri](https://v2.tauri.app/start/prerequisites/) do seu sistema. Na pasta `v2`, execute:

```sh
npm ci
npm run dev
```

Selecione **Abrir quadrinho** ou pressione **Ctrl+O**. Para montar a biblioteca, use **Adicionar pasta**. A seção **Minhas pastas** permite atualizar o índice ou remover pastas da coleção.

No leitor, escolha **Paginado**, **Página dupla** ou **Webtoon**. No modo de página dupla, a capa aparece sozinha, a navegação avança de duas em duas páginas e você pode escolher o sentido de leitura. Use **Anterior**, **Próxima**, as setas ou **Page Up** e **Page Down** para navegar. **Home** e **End** levam ao início e ao fim. **F** alterna entre ajuste à altura e à largura. Use **+**, **−** e **0** para alterar ou redefinir o zoom. Também é possível ajustar o zoom com **Ctrl** e a roda do mouse. Clique e segure dentro de um balão claro com contorno fechado para destacá-lo. Ao soltar, a página volta ao normal.

As imagens de CBZ e CBR podem ser JPEG, PNG, WebP ou GIF. O suporte a CBR usa [rars](https://github.com/bitplane/rars), sob a licença Apache 2.0, e aceita arquivos RAR4 e RAR5 de volume único sem senha. PDF.js e os recursos de PDF vêm no pacote para leitura offline. Temas claro e escuro estão em **Configurações**.

Com o aplicativo fechado, faça backup de `vyu.db` no diretório de dados do aplicativo. O banco guarda o índice, o progresso e as preferências. Os quadrinhos ficam nas pastas que você selecionou e o cache de capas pode ser recriado.

## Empacotar

No Linux, use `npm run build -- --bundles deb`. No Windows, use `npm run build -- --bundles nsis`. Os pacotes são gerados em `src-tauri/target/release/bundle`.
