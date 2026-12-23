/**
 * @fileoverview Gestor de rotas e parâmetros da URL (js/core/Router.js)
 */

import { Logger } from './Logger.js';

/**
 * Classe responsável por extrair, limpar e validar parâmetros de query string da URL.
 */
export class Router {
    /** @type {URLSearchParams} */
    #searchParams;

    /**
     * Cria uma instância do Router com base na query string atual da janela.
     * @param {string} [searchString=window.location.search] - Query string a analisar.
     */
    constructor(searchString = window.location.search) {
        this.#searchParams = new URLSearchParams(searchString);
    }

    /**
     * Extrai e limpa o parâmetro `?nif=` (ou `?client=` se contiver um NIF numérico).
     * Remove espaços e caracteres invisíveis.
     * @returns {string|null} O NIF limpo ou `null` se não estiver presente na URL.
     */
    getNif() {
        const rawNif = this.#searchParams.get('nif') || this.#searchParams.get('client');
        if (!rawNif) {
            return null;
        }
        const cleaned = rawNif.trim().replace(/\s+/g, '');
        Logger.info('Router', `Parâmetro de identificação extraído da URL: "${cleaned}"`);
        return cleaned || null;
    }

    /**
     * Verifica se a rota atual corresponde ao Portal de Administração Interna (`?admin=true`).
     * @returns {boolean}
     */
    isAdminRoute() {
        return this.#searchParams.has('admin');
    }

    /**
     * Extrai e limpa o parâmetro `?portal=` para o Portal Privado do Cliente.
     * @returns {string|null} O NIF/slug limpo ou `null` se não estiver presente.
     */
    getPortalNif() {
        const rawPortal = this.#searchParams.get('portal');
        if (!rawPortal) {
            return null;
        }
        const cleaned = rawPortal.trim().replace(/\s+/g, '');
        Logger.info('Router', `Parâmetro de portal extraído da URL: "${cleaned}"`);
        return cleaned || null;
    }

    /**
     * Extrai e limpa o parâmetro `?key=` usado para autenticar o acesso ao Portal Privado do Cliente.
     * @returns {string|null}
     */
    getPortalKey() {
        const rawKey = this.#searchParams.get('key');
        if (!rawKey) return null;
        const cleaned = rawKey.trim();
        return /^[a-zA-Z0-9_-]{8,64}$/.test(cleaned) ? cleaned : null;
    }

    /**
     * Constrói o link completo para o Portal Privado do Cliente (`?portal=<nif>&key=<token>`).
     * @param {string} nif - NIF do estabelecimento.
     * @param {string} [token] - Token secreto do estabelecimento.
     * @returns {string}
     */
    buildPortalUrl(nif, token = '') {
        const cleanNif = String(nif || '').trim();
        const keyPart = token ? `&key=${encodeURIComponent(token)}` : '';
        return `${this.getBaseUrl()}?portal=${encodeURIComponent(cleanNif)}${keyPart}`;
    }

    /**
     * Devolve o endereço base da aplicação (sem query string).
     * @returns {string}
     */
    getBaseUrl() {
        return `${window.location.origin}${window.location.pathname}`;
    }

    /**
     * Constrói um link completo para gravar numa Tag NFC com o NIF especificado.
     * @param {string} nif - NIF do estabelecimento.
     * @returns {string} URL completa com `?nif=...`
     */
    buildNfcUrl(nif) {
        const cleanNif = String(nif || '').trim();
        return `${this.getBaseUrl()}?nif=${encodeURIComponent(cleanNif)}`;
    }

    /**
     * Redireciona o navegador para um URL externo (ex.: Google Maps oficial do cliente).
     * @param {string} targetUrl - Endereço de destino.
     * @param {number} [delayMs=0] - Atraso opcional em milissegundos antes do redirecionamento.
     * @returns {void}
     */
    redirectTo(targetUrl, delayMs = 0) {
        if (!targetUrl || typeof targetUrl !== 'string') {
            Logger.error('Router', 'Tentativa de redirecionamento para um URL inválido.', targetUrl);
            return;
        }

        // Validação estrita de protocolo para impedir esquemas perigosos (ex: javascript:, data:)
        try {
            const parsed = new URL(targetUrl.trim());
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                Logger.error('Router', 'Protocolo bloqueado no redirecionamento:', parsed.protocol);
                return;
            }
        } catch (_) {
            Logger.error('Router', 'URL malformado bloqueado no redirecionamento:', targetUrl);
            return;
        }

        Logger.info('Router', `A agendar redirecionamento para: ${targetUrl} (em ${delayMs}ms)`);
        if (delayMs > 0) {
            window.setTimeout(() => {
                window.location.href = targetUrl;
            }, delayMs);
        } else {
            window.location.href = targetUrl;
        }
    }
}

