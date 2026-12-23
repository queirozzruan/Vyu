# Vyu v2

Leitor desktop local em Tauri v2. O primeiro marco abre um CBZ e exibe sua primeira página.

## Executar

Instale Node.js 24 LTS, Rust estável e os [pré-requisitos do Tauri](https://v2.tauri.app/start/prerequisites/) do seu sistema. Na pasta `v2`, execute:

```sh
npm ci
npm run dev
```

Selecione **Abrir CBZ** ou pressione **Ctrl+O**. O leitor mostra a primeira página em ordem natural dos nomes de arquivo. As imagens podem ser JPEG, PNG, WebP ou GIF.

## Empacotar

No Linux, use `npm run build -- --bundles deb`. No Windows, use `npm run build -- --bundles nsis`. Os pacotes são gerados em `src-tauri/target/release/bundle`.
