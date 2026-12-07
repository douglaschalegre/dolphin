import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { hindsightConfig } from "./hindsight.ts";

export type Connection = { url: string; keyEnv?: string };
export type AgentProfile = Connection & { uid: string; id: string; bank: string; provisioning?: boolean };
type BetaFeatures = { automaticLearning?: boolean };
type Catalog = { version: 1; profiles: AgentProfile[]; connection?: Connection; beta?: BetaFeatures };
export const SESSION_AGENT = "bdi-agent-profile-v1";
const slug = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const envName = /^[A-Z_][A-Z0-9_]*$/;
function validateIdentity(id: string) {
  if (typeof id !== "string" || !slug.test(id))
    throw new Error("Use um ID com até 64 letras minúsculas, números, hífen ou underscore.");
}
function validateConnection(input: Connection) {
  if (typeof input?.url !== "string" || input.keyEnv !== undefined && (typeof input.keyEnv !== "string" || !envName.test(input.keyEnv)))
    throw new Error("URL ou nome da variável da chave inválido.");
  hindsightConfig({ BDI_HINDSIGHT_URL: input.url, BDI_HINDSIGHT_BANK: "connection-check" });
}
function validate(input: AgentProfile) {
  validateIdentity(input.id);
  validateConnection(input);
  return hindsightConfig({ BDI_HINDSIGHT_URL: input.url, BDI_HINDSIGHT_BANK: input.bank, BDI_AGENT_ID: input.id })!;
}
export function profileMemory(profile: AgentProfile, env = process.env) {
  const config = validate(profile);
  const key = profile.keyEnv && env[profile.keyEnv]?.trim();
  if (profile.keyEnv && !key) throw new Error("Chave do Hindsight não configurada: " + profile.keyEnv);
  return { ...config, key: key || undefined };
}
export function agentRegistry(path: string) {
  function read(): Catalog {
    let raw: string;
    try { raw = readFileSync(path, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, profiles: [] }; throw error; }
    const data: Catalog = JSON.parse(raw);
    if (data.version !== 1 || !Array.isArray(data.profiles)) throw new Error("Cadastro do Dolphin inválido.");
    if (data.connection) validateConnection(data.connection);
    for (const profile of data.profiles) {
      if (!profile || typeof profile.uid !== "string" || !/^[0-9a-f-]{36}$/.test(profile.uid)) throw new Error("Perfil do Dolphin inválido.");
      validate(profile);
    }
    return data;
  }
  function mutate<T>(change: (catalog: Catalog) => T) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const lock = path + ".lock";
    const fd = openSync(lock, "wx", 0o600);
    const temp = path + "." + randomUUID();
    try {
      const catalog = read();
      const result = change(catalog);
      writeFileSync(temp, JSON.stringify(catalog, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      renameSync(temp, path);
      return result;
    } finally {
      try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      finally { closeSync(fd); unlinkSync(lock); }
    }
  }
  return {
    list: (includePending = false) => read().profiles.filter(profile => includePending || !profile.provisioning),
    connection: () => read().connection,
    automaticLearning(): boolean | undefined {
      const value = read().beta?.automaticLearning;
      return typeof value === "boolean" ? value : undefined;
    },
    setAutomaticLearning(enabled: boolean) {
      return mutate(catalog => {
        catalog.beta = { ...catalog.beta, automaticLearning: enabled };
        return enabled;
      });
    },
    setConnection(connection: Connection) {
      validateConnection(connection);
      if (connection.keyEnv && !process.env[connection.keyEnv]?.trim())
        throw new Error("Defina a chave no ambiente do Pi antes de conectar: " + connection.keyEnv);
      return mutate(catalog => { catalog.connection = connection; return connection; });
    },
    reserve(id: string) {
      validateIdentity(id);
      return mutate(catalog => {
        const existing = catalog.profiles.find(x => x.id === id);
        if (existing) {
          if (!existing.provisioning) throw new Error("Esse ID já existe.");
          return existing; // Retry the same remote bank, not a fresh one.
        }
        if (!catalog.connection) throw new Error("Configure o Hindsight com /agents connect.");
        const uid = randomUUID();
        const profile = { ...catalog.connection, uid, id, bank: "dolphin-" + id + "-" + uid, provisioning: true };
        validate(profile);
        catalog.profiles.push(profile);
        return profile;
      });
    },
    activate(expected: AgentProfile) {
      return mutate(catalog => {
        const profile = catalog.profiles.find(x => x.uid === expected.uid);
        if (!profile) throw new Error("O perfil pendente foi removido.");
        delete profile.provisioning;
        return profile;
      });
    },
    remove(expected: AgentProfile) {
      return mutate(({ profiles }) => {
        const index = profiles.findIndex(x => x.uid === expected.uid);
        if (index === -1) throw new Error("O agente já foi removido.");
        profiles.splice(index, 1);
      });
    },
  };
}
