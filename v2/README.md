# Vyu v2

Leitor desktop local em Tauri v2. A versão atual oferece leitura paginada de quadrinhos CBZ e CBR.

## Executar

Instale Node.js 24 LTS, Rust estável e os [pré-requisitos do Tauri](https://v2.tauri.app/start/prerequisites/) do seu sistema. Na pasta `v2`, execute:

```sh
npm ci
npm run dev
```

Selecione **Abrir quadrinho** ou pressione **Ctrl+O**. Use **Anterior**, **Próxima**, as setas ou **Page Up** e **Page Down** para navegar. **Home** e **End** levam ao início e ao fim. As páginas seguem a ordem natural dos nomes dos arquivos e podem ser JPEG, PNG, WebP ou GIF. O suporte a CBR usa [rars](https://github.com/bitplane/rars), sob a licença Apache 2.0, e aceita arquivos RAR4 e RAR5 de volume único sem senha.

## Empacotar

No Linux, use `npm run build -- --bundles deb`. No Windows, use `npm run build -- --bundles nsis`. Os pacotes são gerados em `src-tauri/target/release/bundle`.
