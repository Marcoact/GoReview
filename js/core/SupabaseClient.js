/**
 * @fileoverview Singleton de gestão da instância e ligação ao Supabase (js/core/SupabaseClient.js)
 */

import { ENV, isMockEnvironment } from '../config/env.js';
import { Logger } from './Logger.js';

/**
 * Classe Singleton responsável por inicializar e fornecer a instância única do cliente Supabase.
 */
export class SupabaseClient {
    /** @type {SupabaseClient|null} */
    static #instance = null;

    /** @type {Object|null} */
    #client = null;

    /** @type {boolean} */
    #mockMode = false;

    /** @type {number} */
    #offlineUntil = 0;

    /**
     * Construtor privado do Singleton.
     * Inicializa o SDK do Supabase ou ativa o Mock Mode caso não esteja configurado.
     */
    constructor() {
        if (SupabaseClient.#instance) {
            throw new Error('Use SupabaseClient.getInstance() em vez de instanciar com new.');
        }

        this.#initialize();
    }

    /**
     * Devolve a instância única (Singleton) de `SupabaseClient`.
     * @returns {SupabaseClient}
     */
    static getInstance() {
        if (!SupabaseClient.#instance) {
            SupabaseClient.#instance = new SupabaseClient();
        }
        return SupabaseClient.#instance;
    }

    /**
     * Inicializa a ligação ao Supabase ou ativa o modo de demonstração (Mock Mode).
     * @returns {void}
     */
    #initialize() {
        try {
            if (isMockEnvironment()) {
                this.#mockMode = true;
                Logger.warn(
                    'SupabaseClient',
                    'Credenciais Supabase em modo demonstração. A utilizar Mock Mode local.'
                );
                return;
            }

            if (!window.supabase || typeof window.supabase.createClient !== 'function') {
                this.#mockMode = true;
                Logger.warn(
                    'SupabaseClient',
                    'SDK @supabase/supabase-js indisponível na janela global. Fallback automático para Mock Mode.'
                );
                return;
            }

            this.#client = window.supabase.createClient(ENV.SUPABASE_URL, ENV.SUPABASE_ANON_KEY);
            this.#mockMode = false;
            Logger.info('SupabaseClient', 'Ligação ao Supabase inicializada com sucesso.', {
                url: ENV.SUPABASE_URL
            });
        } catch (error) {
            this.#mockMode = true;
            Logger.error('SupabaseClient', 'Falha ao inicializar cliente Supabase. A ativar Mock Mode.', error);
        }
    }

    /**
     * Devolve o cliente nativo do Supabase (`@supabase/supabase-js`) ou `null` se estiver em Mock Mode.
     * @returns {Object|null}
     */
    getClient() {
        return this.#client;
    }

    /**
     * Indica se o Supabase está temporariamente inacessível (Circuit Breaker ativo).
     * @returns {boolean}
     */
    isTemporarilyOffline() {
        return Date.now() < this.#offlineUntil;
    }

    /**
     * Ativa o Circuit Breaker durante 60 segundos após falha de rede/DNS para evitar esperas repetidas.
     * @param {number} [durationMs=60000]
     */
    markTemporarilyOffline(durationMs = 60000) {
        this.#offlineUntil = Date.now() + durationMs;
    }

    /**
     * Executa uma consulta Supabase com proteção de timeout ultrarrápido (por defeito 1200ms)
     * e Circuit Breaker automático para evitar bloqueios repetidos.
     * @template T
     * @param {Promise<T>} queryPromise - Promessa da consulta Supabase.
     * @param {number} [timeoutMs=1200] - Tempo limite em milissegundos.
     * @returns {Promise<T>}
     */
    async executeWithTimeout(queryPromise, timeoutMs = 1200) {
        if (this.isTemporarilyOffline()) {
            throw new Error('Supabase em cooldown offline (Circuit Breaker). A usar fallback imediato.');
        }

        let timer;
        const timeoutPromise = new Promise((_, reject) => {
            timer = setTimeout(() => {
                this.markTemporarilyOffline();
                reject(new Error(`Timeout na ligação ao Supabase após ${timeoutMs}ms. Fallback local acionado.`));
            }, timeoutMs);
        });

        try {
            const result = await Promise.race([queryPromise, timeoutPromise]);
            if (result && result.error && /fetch|network|timeout|enotfound/i.test(result.error.message || '')) {
                this.markTemporarilyOffline();
            }
            return result;
        } catch (err) {
            this.markTemporarilyOffline();
            throw err;
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * Indica se a aplicação está a correr em Modo de Demonstração (Mock Mode).
     * @returns {boolean}
     */
    isMockMode() {
        return this.#mockMode || !this.#client;
    }
}

