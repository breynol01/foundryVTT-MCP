/**
 * A character's stored Disciplines, keyed by id; one never touched is absent. Read these inside hooks:
 * WoD5e rebuilds `actor.system.disciplines` asynchronously, so it is still incomplete when they run.
 */
export const savedDisciplines = (actor) => actor._source.system.disciplines ?? {};
