import {
  ActionType,
  Match,
  MatchEvent,
  Player,
  PlayerMatchStats,
  TeamMatchStats,
  QuarterScores,
  PlayerCareerAverages,
  getMatchSeason,
  getPlayerSeason,
} from '../types/basketball';
import { getPlayerFullName, hasPersonalData } from './playerDisplay';

export function formatSecondsToMMSS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function findBestPlayerForMatchNumber(
  num: number,
  match: Match,
  allPlayers: Player[],
  defaultSeason = '2026/2027'
): Player | undefined {
  const numMatches = allPlayers.filter((p) => Number(p.number) === Number(num));
  if (numMatches.length === 0) return undefined;

  const matchSeason = getMatchSeason(match, defaultSeason);
  const matchCat = match.teamCategory || 'TEAM';
  const pickPreferred = (candidates: Player[]): Player => {
    const byCat = candidates.filter((p) => (p.teamCategory || 'TEAM') === matchCat);
    const pool = byCat.length > 0 ? byCat : candidates;
    const withPii = pool.find((p) => hasPersonalData(p));
    return withPii || pool[0];
  };

  const exactSeason = numMatches.filter(
    (p) => getPlayerSeason(p, defaultSeason) === matchSeason
  );
  if (exactSeason.length === 1) return exactSeason[0];
  if (exactSeason.length > 1) return pickPreferred(exactSeason);

  // Legacy players without an explicit season field
  const noExplicitSeason = numMatches.filter((p) => !p.season?.trim());
  if (noExplicitSeason.length === 1) return noExplicitSeason[0];
  if (noExplicitSeason.length > 1) return pickPreferred(noExplicitSeason);

  // Single-roster fallback ONLY if no player in the club is explicitly assigned to matchSeason yet
  // (e.g. matches played before multi-season rosters were created, then roster imported via ŁZKosz).
  if (numMatches.length === 1) {
    const hasRosterForMatchSeason = allPlayers.some(
      (p) => p.season?.trim() && getPlayerSeason(p, defaultSeason) === matchSeason
    );
    if (!hasRosterForMatchSeason) {
      return numMatches[0];
    }
  }

  return undefined;
}

export function isPlayerDirectlyInMatch(playerId: string, match: Match): boolean {
  if (match.rosterPlayerIds?.includes(playerId)) return true;
  if (match.onCourtPlayerIds?.includes(playerId)) return true;
  if (match.playerSecondsPlayed && (match.playerSecondsPlayed[playerId] || 0) > 0) return true;
  if (
    match.playerQuarterSecondsPlayed &&
    Object.values(match.playerQuarterSecondsPlayed).some(
      (qMap) => (qMap?.[playerId] || 0) > 0
    )
  ) {
    return true;
  }
  return (match.events || []).some(
    (e) =>
      e.playerId === playerId ||
      e.subOutPlayerId === playerId ||
      e.assistedByPlayerId === playerId ||
      Boolean(e.onCourtPlayerIds?.includes(playerId))
  );
}

export interface MatchOrphanAliasResolution {
  orphanIdToTargetPlayer: Map<string, Player>;
  orphanNumberToTargetPlayer: Map<number, Player>;
  playerAliasIds: Map<string, Set<string>>;
  unresolvedOrphans: Map<string, { number: number; name?: string }>;
  unresolvedMissingIdNumbers: Map<number, string | undefined>;
}

export function resolveMatchPlayerAliases(
  match: Match,
  allPlayers: Player[] = [],
  defaultSeason = '2026/2027'
): MatchOrphanAliasResolution {
  const allPlayerIdSet = new Set(allPlayers.map((p) => p.id));
  const orphanIdMeta = new Map<string, { number: number; name?: string }>();
  const orphanIdToTargetPlayer = new Map<string, Player>();
  const orphanNumberToTargetPlayer = new Map<number, Player>();
  const playerAliasIds = new Map<string, Set<string>>();
  const unresolvedOrphans = new Map<string, { number: number; name?: string }>();
  const unresolvedMissingIdNumbers = new Map<number, string | undefined>();

  for (const p of allPlayers) {
    playerAliasIds.set(p.id, new Set([p.id]));
  }

  for (const e of match.events || []) {
    if (e.playerId && !allPlayerIdSet.has(e.playerId) && e.playerNumber !== undefined) {
      const existingMeta = orphanIdMeta.get(e.playerId);
      orphanIdMeta.set(e.playerId, {
        number: e.playerNumber,
        name: existingMeta?.name || e.playerName,
      });
    }
    if (
      e.subOutPlayerId &&
      !allPlayerIdSet.has(e.subOutPlayerId) &&
      e.subOutPlayerNumber !== undefined
    ) {
      if (!orphanIdMeta.has(e.subOutPlayerId)) {
        orphanIdMeta.set(e.subOutPlayerId, { number: e.subOutPlayerNumber });
      }
    }
    if (e.team === 'our' && !e.playerId && e.playerNumber !== undefined) {
      const target = findBestPlayerForMatchNumber(
        e.playerNumber,
        match,
        allPlayers,
        defaultSeason
      );
      if (target) {
        orphanNumberToTargetPlayer.set(e.playerNumber, target);
      } else if (!unresolvedMissingIdNumbers.has(e.playerNumber)) {
        unresolvedMissingIdNumbers.set(e.playerNumber, e.playerName);
      }
    }
  }

  for (const [orphanId, meta] of orphanIdMeta.entries()) {
    const target = findBestPlayerForMatchNumber(
      meta.number,
      match,
      allPlayers,
      defaultSeason
    );
    if (target) {
      orphanIdToTargetPlayer.set(orphanId, target);
      const set = playerAliasIds.get(target.id) || new Set([target.id]);
      set.add(orphanId);
      playerAliasIds.set(target.id, set);
    } else {
      unresolvedOrphans.set(orphanId, meta);
    }
  }

  return {
    orphanIdToTargetPlayer,
    orphanNumberToTargetPlayer,
    playerAliasIds,
    unresolvedOrphans,
    unresolvedMissingIdNumbers,
  };
}

function getAliasIdSetForPlayer(
  player: Player,
  matchObj?: Match,
  allPlayers?: Player[],
  defaultSeason = '2026/2027'
): { aliasIds: Set<string>; resolution?: MatchOrphanAliasResolution } {
  if (matchObj && allPlayers && allPlayers.length > 0) {
    const resolution = resolveMatchPlayerAliases(matchObj, allPlayers, defaultSeason);
    const aliasIds = resolution.playerAliasIds.get(player.id) || new Set([player.id]);
    return { aliasIds, resolution };
  }
  return { aliasIds: new Set([player.id]) };
}

function toIdSet(playerIdOrSet: string | Set<string>): Set<string> {
  return typeof playerIdOrSet === 'string' ? new Set([playerIdOrSet]) : playerIdOrSet;
}

function lineupHasAny(lineup: string[], idSet: Set<string>): boolean {
  for (const id of lineup) {
    if (idSet.has(id)) return true;
  }
  return false;
}

export function estimatePlayerQuarterSecondsFromEvents(
  playerIdOrSet: string | Set<string>,
  events: MatchEvent[],
  matchObj: Match
): Record<number, number> {
  const idSet = toIdSet(playerIdOrSet);
  const perQuarter: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  if (!events || events.length === 0) return perQuarter;

  const eventsByQuarter = new Map<number, MatchEvent[]>();
  for (const ev of events) {
    const q = Math.min(ev.quarter || 1, 5);
    const list = eventsByQuarter.get(q);
    if (list) list.push(ev);
    else eventsByQuarter.set(q, [ev]);
  }

  let lastKnownLineup: string[] = [];

  const sortedQuarters = Array.from(eventsByQuarter.keys()).sort((a, b) => a - b);
  for (const q of sortedQuarters) {
    const qEvents = eventsByQuarter.get(q) || [];
    const qStartClock = (q >= 5 ? 5 : matchObj.quarterMinutes || 8) * 60;
    let prevClock = qStartClock;
    let qSeconds = 0;

    const firstWithCourt = qEvents.find(
      (ev) => Array.isArray(ev.onCourtPlayerIds) && ev.onCourtPlayerIds.length > 0
    );
    let currentLineup: string[] = [];
    if (firstWithCourt && firstWithCourt.onCourtPlayerIds) {
      currentLineup = [...firstWithCourt.onCourtPlayerIds];
      if (firstWithCourt === qEvents[0]) {
        if (
          firstWithCourt.type === 'SUBSTITUTION' &&
          firstWithCourt.playerId &&
          firstWithCourt.subOutPlayerId
        ) {
          currentLineup = currentLineup.map((id) =>
            id === firstWithCourt.playerId ? firstWithCourt.subOutPlayerId! : id
          );
        } else if (firstWithCourt.type === 'SUB_IN' && firstWithCourt.playerId) {
          currentLineup = currentLineup.filter((id) => id !== firstWithCourt.playerId);
        } else if (
          firstWithCourt.type === 'SUB_OUT' &&
          firstWithCourt.playerId &&
          !currentLineup.includes(firstWithCourt.playerId)
        ) {
          currentLineup = [...currentLineup, firstWithCourt.playerId];
        }
      }
    } else if (lastKnownLineup.length > 0) {
      currentLineup = [...lastKnownLineup];
    }

    for (const ev of qEvents) {
      const evClock = typeof ev.clockSeconds === 'number' ? ev.clockSeconds : prevClock;
      if (evClock < prevClock) {
        const delta = prevClock - evClock;
        if (lineupHasAny(currentLineup, idSet)) {
          qSeconds += delta;
        }
        prevClock = evClock;
      } else if (evClock > prevClock) {
        prevClock = evClock;
      }
      if (Array.isArray(ev.onCourtPlayerIds) && ev.onCourtPlayerIds.length > 0) {
        currentLineup = [...ev.onCourtPlayerIds];
      }
    }

    if (prevClock < qStartClock && lineupHasAny(currentLineup, idSet)) {
      let endClock = 0;
      if (q === matchObj.currentQuarter) {
        endClock = Math.max(0, Math.min(prevClock, matchObj.clockSeconds ?? prevClock));
      } else if (q < matchObj.currentQuarter || matchObj.status === 'finished') {
        endClock = 0;
      } else {
        endClock = prevClock;
      }
      if (endClock < prevClock) {
        qSeconds += prevClock - endClock;
      }
    }

    perQuarter[q] = Math.max(0, Math.floor(qSeconds));

    if (currentLineup.length > 0) {
      lastKnownLineup = currentLineup;
    }
  }

  return perQuarter;
}

function estimatePlayerSecondsFromEvents(
  playerIdOrSet: string | Set<string>,
  events: MatchEvent[],
  matchObj: Match
): number {
  const byQuarter = estimatePlayerQuarterSecondsFromEvents(playerIdOrSet, events, matchObj);
  return Object.values(byQuarter).reduce((sum, s) => sum + s, 0);
}

export function calculatePlayerQuarterSeconds(
  playerId: string,
  events: MatchEvent[],
  matchObj?: Match,
  allPlayers?: Player[],
  defaultSeason = '2026/2027'
): Record<number, number> {
  const result: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  if (!matchObj) return result;

  let aliasIds = new Set<string>([playerId]);
  if (allPlayers && allPlayers.length > 0) {
    const resolution = resolveMatchPlayerAliases(matchObj, allPlayers, defaultSeason);
    aliasIds = resolution.playerAliasIds.get(playerId) || aliasIds;
  }

  const recorded = matchObj.playerQuarterSecondsPlayed;
  const usesStintTracking =
    matchObj.onCourtEntryClock !== undefined || matchObj.playerBankedQuarterSeconds !== undefined;
  if (recorded && (usesStintTracking || Object.keys(recorded).length > 0)) {
    let recordedTotal = 0;
    for (const [qStr, playerMap] of Object.entries(recorded)) {
      const qNum = Math.min(Math.max(1, Number(qStr) || 1), 5);
      let qSum = 0;
      for (const aid of aliasIds) {
        qSum += Math.max(0, Math.floor(playerMap?.[aid] || 0));
      }
      result[qNum] = (result[qNum] || 0) + qSum;
      recordedTotal += qSum;
    }
    if (recordedTotal > 0) {
      return result;
    }
  }

  const estimated = estimatePlayerQuarterSecondsFromEvents(aliasIds, events, matchObj);
  const estimatedTotal = Object.values(estimated).reduce((sum, s) => sum + s, 0);
  if (estimatedTotal > 0) {
    return estimated;
  }

  let totalRecorded = 0;
  for (const aid of aliasIds) {
    totalRecorded += Math.max(0, Math.floor(matchObj.playerSecondsPlayed?.[aid] || 0));
  }
  if (totalRecorded > 0 && (matchObj.currentQuarter || 1) === 1) {
    result[1] = totalRecorded;
    return result;
  }

  return result;
}

function eventBelongsToPlayer(
  e: MatchEvent,
  player: Player,
  aliasIds: Set<string>,
  resolution?: MatchOrphanAliasResolution
): boolean {
  if (e.playerId && aliasIds.has(e.playerId)) return true;
  if (e.team === 'our' && !e.playerId && e.playerNumber !== undefined) {
    if (e.playerNumber === player.number) {
      if (!resolution) return true;
      const resolvedTarget = resolution.orphanNumberToTargetPlayer.get(e.playerNumber);
      if (resolvedTarget) return resolvedTarget.id === player.id;
      return player.id === `legacy-num-${e.playerNumber}`;
    }
  }
  return false;
}

export function getPlayerEventsInMatch(
  player: Player,
  matchObj: Match,
  allPlayers?: Player[],
  defaultSeason = '2026/2027'
): MatchEvent[] {
  const { aliasIds, resolution } = getAliasIdSetForPlayer(
    player,
    matchObj,
    allPlayers,
    defaultSeason
  );
  return (matchObj.events || []).filter((e) => {
    if (eventBelongsToPlayer(e, player, aliasIds, resolution)) return true;
    if (e.subOutPlayerId && aliasIds.has(e.subOutPlayerId)) return true;
    if (
      e.type === 'SUBSTITUTION' &&
      !e.subOutPlayerId &&
      e.subOutPlayerNumber === player.number
    ) {
      if (!resolution) return true;
      const target = findBestPlayerForMatchNumber(
        e.subOutPlayerNumber,
        matchObj,
        allPlayers || [],
        defaultSeason
      );
      return target ? target.id === player.id : player.id === `legacy-num-${e.subOutPlayerNumber}`;
    }
    return false;
  });
}

export function calculatePlayerStats(
  player: Player,
  events: MatchEvent[],
  matchOrOnCourtIds?: Match | string[],
  allPlayers?: Player[],
  defaultSeason = '2026/2027'
): PlayerMatchStats {
  const matchObj =
    matchOrOnCourtIds && !Array.isArray(matchOrOnCourtIds) && typeof matchOrOnCourtIds === 'object'
      ? (matchOrOnCourtIds as Match)
      : undefined;

  const { aliasIds, resolution } = getAliasIdSetForPlayer(
    player,
    matchObj,
    allPlayers,
    defaultSeason
  );

  const playerEvents = events.filter((e) =>
    eventBelongsToPlayer(e, player, aliasIds, resolution)
  );

  let pts = 0;
  let fg2m = 0;
  let fg2a = 0;
  let fg3m = 0;
  let fg3a = 0;
  let ftm = 0;
  let fta = 0;
  let offReb = 0;
  let defReb = 0;
  let ast = 0;
  let stl = 0;
  let blk = 0;
  let tov = 0;
  let fouls = 0;

  for (const e of playerEvents) {
    switch (e.type) {
      case '2PT_MADE':
        pts += 2;
        fg2m += 1;
        fg2a += 1;
        break;
      case '2PT_MISS':
        fg2a += 1;
        break;
      case '3PT_MADE':
        pts += 3;
        fg3m += 1;
        fg3a += 1;
        break;
      case '3PT_MISS':
        fg3a += 1;
        break;
      case 'FT_MADE':
        pts += 1;
        ftm += 1;
        fta += 1;
        break;
      case 'FT_MISS':
        fta += 1;
        break;
      case 'OFF_REB':
        offReb += 1;
        break;
      case 'DEF_REB':
        defReb += 1;
        break;
      case 'ASSIST':
        ast += 1;
        break;
      case 'STEAL':
        stl += 1;
        break;
      case 'BLOCK':
        blk += 1;
        break;
      case 'TURNOVER':
        tov += 1;
        break;
      case 'FOUL':
        fouls += 1;
        break;
    }
  }

  // Obliczenie statystyki +/- (bilans punktowy drużyny podczas obecności zawodnika na parkiecie):
  let plusMinus = 0;
  for (const e of events) {
    const { ourPts, oppPts } = getEventPoints(e);
    const netPoints = ourPts - oppPts;
    if (netPoints === 0) continue;

    let wasOnCourt = false;
    if (e.onCourtPlayerIds && Array.isArray(e.onCourtPlayerIds) && e.onCourtPlayerIds.length > 0) {
      wasOnCourt = lineupHasAny(e.onCourtPlayerIds, aliasIds);
    } else if (
      eventBelongsToPlayer(e, player, aliasIds, resolution) ||
      (e.assistedByPlayerId && aliasIds.has(e.assistedByPlayerId))
    ) {
      wasOnCourt = true;
    } else if (Array.isArray(matchOrOnCourtIds)) {
      wasOnCourt = lineupHasAny(matchOrOnCourtIds, aliasIds);
    } else if (matchObj) {
      if (matchObj.onCourtPlayerIds && lineupHasAny(matchObj.onCourtPlayerIds, aliasIds)) {
        wasOnCourt = true;
      } else if (
        matchObj.rosterPlayerIds &&
        matchObj.rosterPlayerIds.length <= 5 &&
        lineupHasAny(matchObj.rosterPlayerIds, aliasIds)
      ) {
        wasOnCourt = true;
      }
    }

    if (wasOnCourt) {
      plusMinus += netPoints;
    }
  }

  const fgm = fg2m + fg3m;
  const fga = fg2a + fg3a;
  const fgPct = fga > 0 ? Math.round((fgm / fga) * 100) : 0;
  const fg2Pct = fg2a > 0 ? Math.round((fg2m / fg2a) * 100) : 0;
  const fg3Pct = fg3a > 0 ? Math.round((fg3m / fg3a) * 100) : 0;
  const ftPct = fta > 0 ? Math.round((ftm / fta) * 100) : 0;
  const totReb = offReb + defReb;

  // FIBA Evaluation formula:
  const missedFg = fga - fgm;
  const missedFt = fta - ftm;
  const evalScore = pts + totReb + ast + stl + blk - (missedFg + missedFt + tov);

  let secondsPlayed = 0;
  if (matchObj) {
    if (matchObj.playerSecondsPlayed) {
      for (const aid of aliasIds) {
        secondsPlayed += Math.max(0, Math.floor(matchObj.playerSecondsPlayed[aid] || 0));
      }
    }
    if (secondsPlayed === 0 && matchObj.playerQuarterSecondsPlayed) {
      for (const qMap of Object.values(matchObj.playerQuarterSecondsPlayed)) {
        for (const aid of aliasIds) {
          secondsPlayed += Math.max(0, Math.floor(qMap?.[aid] || 0));
        }
      }
    }
    if (secondsPlayed === 0) {
      secondsPlayed = estimatePlayerSecondsFromEvents(aliasIds, events, matchObj);
    }
  }

  return {
    playerId: player.id,
    playerNumber: player.number,
    playerName: getPlayerFullName(player),
    pts,
    plusMinus,
    fg2m,
    fg2a,
    fg2Pct,
    fg3m,
    fg3a,
    fg3Pct,
    fgm,
    fga,
    fgPct,
    ftm,
    fta,
    ftPct,
    offReb,
    defReb,
    totReb,
    ast,
    stl,
    blk,
    tov,
    fouls,
    eval: evalScore,
    secondsPlayed,
  };
}

export function didPlayerParticipateInMatch(
  player: Player,
  match: Match,
  allPlayers?: Player[],
  defaultSeason = '2026/2027'
): boolean {
  const { aliasIds, resolution } = getAliasIdSetForPlayer(
    player,
    match,
    allPlayers,
    defaultSeason
  );

  for (const aid of aliasIds) {
    if (match.rosterPlayerIds?.includes(aid)) return true;
    if (match.onCourtPlayerIds?.includes(aid)) return true;
    if ((match.playerSecondsPlayed?.[aid] || 0) > 0) return true;
    if (
      match.playerQuarterSecondsPlayed &&
      Object.values(match.playerQuarterSecondsPlayed).some((qm) => (qm?.[aid] || 0) > 0)
    ) {
      return true;
    }
  }

  if (
    (match.events || []).some(
      (e) =>
        eventBelongsToPlayer(e, player, aliasIds, resolution) ||
        (e.subOutPlayerId && aliasIds.has(e.subOutPlayerId)) ||
        (e.assistedByPlayerId && aliasIds.has(e.assistedByPlayerId)) ||
        Boolean(e.onCourtPlayerIds && lineupHasAny(e.onCourtPlayerIds, aliasIds))
    )
  ) {
    return true;
  }

  return false;
}

export function resolveRosterForMatch(
  match: Match,
  allPlayers: Player[],
  defaultSeason = '2026/2027'
): Player[] {
  const resolution = resolveMatchPlayerAliases(match, allPlayers, defaultSeason);
  const resolvedMap = new Map<string, Player>();

  for (const p of allPlayers) {
    const aliasIds = resolution.playerAliasIds.get(p.id) || new Set([p.id]);
    const isDirect = isPlayerDirectlyInMatch(p.id, match);
    const hasResolvedOrphan =
      aliasIds.size > 1 ||
      Array.from(resolution.orphanNumberToTargetPlayer.values()).some((tp) => tp.id === p.id);

    if (isDirect || hasResolvedOrphan) {
      resolvedMap.set(p.id, p);
    }
  }

  const matchSeason = getMatchSeason(match, defaultSeason);

  // Add synthetic Player cards for orphaned event participants whose jersey number no longer exists in roster
  for (const [orphanId, meta] of resolution.unresolvedOrphans.entries()) {
    resolvedMap.set(orphanId, {
      id: orphanId,
      teamCategory: match.teamCategory || 'TEAM',
      season: matchSeason,
      firstName: '',
      lastName: meta.name?.trim() || '',
      number: meta.number,
      createdAt: 0,
    });
  }

  for (const [num, name] of resolution.unresolvedMissingIdNumbers.entries()) {
    const synthId = `legacy-num-${num}`;
    if (!resolvedMap.has(synthId)) {
      resolvedMap.set(synthId, {
        id: synthId,
        teamCategory: match.teamCategory || 'TEAM',
        season: matchSeason,
        firstName: '',
        lastName: name?.trim() || '',
        number: num,
        createdAt: 0,
      });
    }
  }

  if (resolvedMap.size > 0) {
    return Array.from(resolvedMap.values()).sort((a, b) => a.number - b.number);
  }

  // Fallback for matches with 0 recorded events / empty rosterPlayerIds
  const seasonRoster = allPlayers.filter(
    (p) => getPlayerSeason(p, defaultSeason) === matchSeason
  );
  const fallback = seasonRoster.length > 0 ? seasonRoster : allPlayers;
  return [...fallback].sort((a, b) => a.number - b.number);
}

export function calculateTeamStats(playerStats: PlayerMatchStats[]): TeamMatchStats {
  const totals: TeamMatchStats = {
    pts: 0,
    fg2m: 0,
    fg2a: 0,
    fg2Pct: 0,
    fg3m: 0,
    fg3a: 0,
    fg3Pct: 0,
    fgm: 0,
    fga: 0,
    fgPct: 0,
    ftm: 0,
    fta: 0,
    ftPct: 0,
    offReb: 0,
    defReb: 0,
    totReb: 0,
    ast: 0,
    stl: 0,
    blk: 0,
    tov: 0,
    fouls: 0,
    eval: 0,
    secondsPlayed: 0,
  };

  for (const s of playerStats) {
    totals.pts += s.pts;
    totals.fg2m += s.fg2m;
    totals.fg2a += s.fg2a;
    totals.fg3m += s.fg3m;
    totals.fg3a += s.fg3a;
    totals.fgm += s.fgm;
    totals.fga += s.fga;
    totals.ftm += s.ftm;
    totals.fta += s.fta;
    totals.offReb += s.offReb;
    totals.defReb += s.defReb;
    totals.totReb += s.totReb;
    totals.ast += s.ast;
    totals.stl += s.stl;
    totals.blk += s.blk;
    totals.tov += s.tov;
    totals.fouls += s.fouls;
    totals.eval += s.eval;
    totals.secondsPlayed += s.secondsPlayed || 0;
  }

  totals.fg2Pct = totals.fg2a > 0 ? Math.round((totals.fg2m / totals.fg2a) * 100) : 0;
  totals.fg3Pct = totals.fg3a > 0 ? Math.round((totals.fg3m / totals.fg3a) * 100) : 0;
  totals.fgPct = totals.fga > 0 ? Math.round((totals.fgm / totals.fga) * 100) : 0;
  totals.ftPct = totals.fta > 0 ? Math.round((totals.ftm / totals.fta) * 100) : 0;

  return totals;
}

export function getEventPoints(e: Partial<MatchEvent> & { type: ActionType }): { ourPts: number; oppPts: number } {
  switch (e.type) {
    case '2PT_MADE':
      return { ourPts: 2, oppPts: 0 };
    case '3PT_MADE':
      return { ourPts: 3, oppPts: 0 };
    case 'FT_MADE':
      return { ourPts: 1, oppPts: 0 };
    case 'MANUAL_OUR_PLUS_1':
      return { ourPts: 1, oppPts: 0 };
    case 'MANUAL_OUR_PLUS_2':
      return { ourPts: 2, oppPts: 0 };
    case 'MANUAL_OUR_PLUS_3':
      return { ourPts: 3, oppPts: 0 };
    case 'MANUAL_OUR_MINUS_1':
      return { ourPts: -1, oppPts: 0 };
    case 'OPP_1PT':
      return { ourPts: 0, oppPts: 1 };
    case 'OPP_2PT':
      return { ourPts: 0, oppPts: 2 };
    case 'OPP_3PT':
      return { ourPts: 0, oppPts: 3 };
    case 'OPP_MINUS_1':
      return { ourPts: 0, oppPts: -1 };
    default:
      return { ourPts: 0, oppPts: 0 };
  }
}

export function recalculateMatchScores(
  events: MatchEvent[],
  manualAdjustOur = 0,
  manualAdjustOpp = 0
): {
  ourScore: number;
  oppScore: number;
  quarterScores: QuarterScores;
  updatedEvents: MatchEvent[];
} {
  const quarterScores: QuarterScores = {
    q1: { our: 0, opp: 0 },
    q2: { our: 0, opp: 0 },
    q3: { our: 0, opp: 0 },
    q4: { our: 0, opp: 0 },
    ot: { our: 0, opp: 0 },
  };

  let ourScore = 0;
  let oppScore = 0;

  const updatedEvents: MatchEvent[] = events.map((e) => {
    const { ourPts, oppPts } = getEventPoints(e);
    ourScore = Math.max(0, ourScore + ourPts);
    oppScore = Math.max(0, oppScore + oppPts);

    const q = e.quarter || 1;
    if (q === 1) {
      quarterScores.q1.our = Math.max(0, quarterScores.q1.our + ourPts);
      quarterScores.q1.opp = Math.max(0, quarterScores.q1.opp + oppPts);
    } else if (q === 2) {
      quarterScores.q2.our = Math.max(0, quarterScores.q2.our + ourPts);
      quarterScores.q2.opp = Math.max(0, quarterScores.q2.opp + oppPts);
    } else if (q === 3) {
      quarterScores.q3.our = Math.max(0, quarterScores.q3.our + ourPts);
      quarterScores.q3.opp = Math.max(0, quarterScores.q3.opp + oppPts);
    } else if (q === 4) {
      quarterScores.q4.our = Math.max(0, quarterScores.q4.our + ourPts);
      quarterScores.q4.opp = Math.max(0, quarterScores.q4.opp + oppPts);
    } else {
      if (!quarterScores.ot) quarterScores.ot = { our: 0, opp: 0 };
      quarterScores.ot.our = Math.max(0, quarterScores.ot.our + ourPts);
      quarterScores.ot.opp = Math.max(0, quarterScores.ot.opp + oppPts);
    }

    const isOurTeam = ourPts !== 0 || !e.type.startsWith('OPP_');
    const pts = isOurTeam ? ourPts : oppPts;

    return {
      ...e,
      team: (e.team || (isOurTeam ? 'our' : 'opp')) as 'our' | 'opp',
      points: typeof e.points === 'number' ? e.points : pts,
      ourScoreAfter: ourScore,
      oppScoreAfter: oppScore,
    };
  });

  ourScore = Math.max(0, ourScore + manualAdjustOur);
  oppScore = Math.max(0, oppScore + manualAdjustOpp);

  return {
    ourScore,
    oppScore,
    quarterScores,
    updatedEvents,
  };
}

export function calculateSeasonAverages(
  players: Player[],
  matches: Match[],
  defaultSeason = '2026/2027'
): PlayerCareerAverages[] {
  return players
    .map((player) => {
      let gamesPlayed = 0;
      let totalPts = 0;
      let totalPlusMinus = 0;
      let totalReb = 0;
      let totalAst = 0;
      let totalStl = 0;
      let totalBlk = 0;
      let totalFgm = 0;
      let totalFga = 0;
      let totalFtm = 0;
      let totalFta = 0;
      let totalEval = 0;
      let highScore = 0;
      let totalSecondsPlayed = 0;

      for (const m of matches) {
        if (didPlayerParticipateInMatch(player, m, players, defaultSeason)) {
          gamesPlayed++;
          const pStats = calculatePlayerStats(player, m.events, m, players, defaultSeason);
          totalPts += pStats.pts;
          totalPlusMinus += pStats.plusMinus;
          totalReb += pStats.totReb;
          totalAst += pStats.ast;
          totalStl += pStats.stl;
          totalBlk += pStats.blk;
          totalFgm += pStats.fgm;
          totalFga += pStats.fga;
          totalFtm += pStats.ftm;
          totalFta += pStats.fta;
          totalEval += pStats.eval;
          totalSecondsPlayed += pStats.secondsPlayed;
          if (pStats.pts > highScore) highScore = pStats.pts;
        }
      }

      const ppg = gamesPlayed > 0 ? Number((totalPts / gamesPlayed).toFixed(1)) : 0;
      const plusMinusAvg = gamesPlayed > 0 ? Number((totalPlusMinus / gamesPlayed).toFixed(1)) : 0;
      const rpg = gamesPlayed > 0 ? Number((totalReb / gamesPlayed).toFixed(1)) : 0;
      const apg = gamesPlayed > 0 ? Number((totalAst / gamesPlayed).toFixed(1)) : 0;
      const spg = gamesPlayed > 0 ? Number((totalStl / gamesPlayed).toFixed(1)) : 0;
      const bpg = gamesPlayed > 0 ? Number((totalBlk / gamesPlayed).toFixed(1)) : 0;
      const evalAvg = gamesPlayed > 0 ? Number((totalEval / gamesPlayed).toFixed(1)) : 0;
      const fgPct = totalFga > 0 ? Math.round((totalFgm / totalFga) * 100) : 0;
      const ftPct = totalFta > 0 ? Math.round((totalFtm / totalFta) * 100) : 0;
      const mpg = gamesPlayed > 0 ? Number((totalSecondsPlayed / gamesPlayed / 60).toFixed(1)) : 0;

      return {
        playerId: player.id,
        playerName: getPlayerFullName(player),
        playerNumber: player.number,
        gamesPlayed,
        totalPts,
        ppg,
        totalPlusMinus,
        plusMinusAvg,
        totalReb,
        rpg,
        totalAst,
        apg,
        totalStl,
        spg,
        totalBlk,
        bpg,
        fgPct,
        ftPct,
        evalAvg,
        highScore,
        totalSecondsPlayed,
        mpg,
      };
    })
    .sort((a, b) => b.ppg - a.ppg || b.totalPts - a.totalPts);
}

export function countMatchesWithOrphanedStats(
  matches: Match[],
  players: Player[],
  defaultSeason = '2026/2027'
): number {
  let count = 0;
  for (const m of matches) {
    const resolution = resolveMatchPlayerAliases(m, players, defaultSeason);
    if (
      resolution.orphanIdToTargetPlayer.size > 0 ||
      resolution.orphanNumberToTargetPlayer.size > 0
    ) {
      count++;
    }
  }
  return count;
}

function remapFlatSecondsMap(
  rec: Record<string, number> | undefined,
  idRemap: Map<string, string>,
  sumValues: boolean
): Record<string, number> | undefined {
  if (!rec) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(rec)) {
    const nextK = idRemap.get(k) || k;
    if (sumValues && out[nextK] !== undefined) {
      out[nextK] += v;
    } else {
      out[nextK] = v;
    }
  }
  return out;
}

function remapQuarterSecondsMap(
  rec: Record<number, Record<string, number>> | undefined,
  idRemap: Map<string, string>
): Record<number, Record<string, number>> | undefined {
  if (!rec) return undefined;
  const out: Record<number, Record<string, number>> = {};
  for (const [qStr, qMap] of Object.entries(rec)) {
    const qNum = Number(qStr);
    const remapped = remapFlatSecondsMap(qMap, idRemap, true);
    if (remapped) out[qNum] = remapped;
  }
  return out;
}

export function rebuildMatchPlayerLinksAndStats(
  matches: Match[],
  players: Player[],
  targetSeason = 'all',
  defaultSeason = '2026/2027'
): {
  updatedMatches: Match[];
  targetMatchesCount: number;
  repairedMatchesCount: number;
  relinkedEventsCount: number;
  repairedTimeCount: number;
} {
  let targetMatchesCount = 0;
  let repairedMatchesCount = 0;
  let relinkedEventsCount = 0;
  let repairedTimeCount = 0;

  const updatedMatches = matches.map((m) => {
    const matchSeason = getMatchSeason(m, defaultSeason);
    if (targetSeason !== 'all' && matchSeason !== targetSeason) {
      return m;
    }
    targetMatchesCount++;

    const resolution = resolveMatchPlayerAliases(m, players, defaultSeason);
    const idRemap = new Map<string, string>();
    for (const [orphanId, targetPlayer] of resolution.orphanIdToTargetPlayer.entries()) {
      idRemap.set(orphanId, targetPlayer.id);
    }

    let matchRelinkedEvents = 0;
    let matchChanged = false;

    const nextEvents = (m.events || []).map((e) => {
      let nextPlayerId = e.playerId;
      let nextSubOutId = e.subOutPlayerId;
      let nextAssistId = e.assistedByPlayerId;
      let nextOnCourt = e.onCourtPlayerIds;

      if (nextPlayerId && idRemap.has(nextPlayerId)) {
        nextPlayerId = idRemap.get(nextPlayerId);
        matchRelinkedEvents++;
      } else if (
        e.team === 'our' &&
        !nextPlayerId &&
        e.playerNumber !== undefined &&
        resolution.orphanNumberToTargetPlayer.has(e.playerNumber)
      ) {
        nextPlayerId = resolution.orphanNumberToTargetPlayer.get(e.playerNumber)!.id;
        matchRelinkedEvents++;
      }

      if (nextSubOutId && idRemap.has(nextSubOutId)) {
        nextSubOutId = idRemap.get(nextSubOutId);
        matchRelinkedEvents++;
      }

      if (nextAssistId && idRemap.has(nextAssistId)) {
        nextAssistId = idRemap.get(nextAssistId);
      }

      if (Array.isArray(e.onCourtPlayerIds) && e.onCourtPlayerIds.some((id) => idRemap.has(id))) {
        nextOnCourt = Array.from(new Set(e.onCourtPlayerIds.map((id) => idRemap.get(id) || id)));
      }

      if (
        nextPlayerId !== e.playerId ||
        nextSubOutId !== e.subOutPlayerId ||
        nextAssistId !== e.assistedByPlayerId ||
        nextOnCourt !== e.onCourtPlayerIds
      ) {
        matchChanged = true;
        return {
          ...e,
          playerId: nextPlayerId,
          subOutPlayerId: nextSubOutId,
          assistedByPlayerId: nextAssistId,
          onCourtPlayerIds: nextOnCourt,
        };
      }
      return e;
    });

    const participantIds = new Set<string>(
      (m.rosterPlayerIds || []).map((id) => idRemap.get(id) || id)
    );
    const nextOnCourtIds = Array.from(
      new Set((m.onCourtPlayerIds || []).map((id) => idRemap.get(id) || id))
    );
    nextOnCourtIds.forEach((id) => participantIds.add(id));

    for (const e of nextEvents) {
      if (e.team === 'our' && e.playerId) participantIds.add(e.playerId);
      if (e.subOutPlayerId) participantIds.add(e.subOutPlayerId);
      e.onCourtPlayerIds?.forEach((id) => participantIds.add(id));
    }

    const nextSecondsPlayed = {
      ...(remapFlatSecondsMap(m.playerSecondsPlayed, idRemap, true) || {}),
    };
    const nextQuarterSeconds: Record<number, Record<string, number>> = {
      ...(remapQuarterSecondsMap(m.playerQuarterSecondsPlayed, idRemap) || {}),
    };
    const nextBankedSeconds = remapQuarterSecondsMap(m.playerBankedQuarterSeconds, idRemap);
    const nextEntryClock = remapFlatSecondsMap(m.onCourtEntryClock, idRemap, false);

    if (idRemap.size > 0) {
      matchChanged = true;
    }

    // Backfill playing time from events if a participant has 0 seconds recorded
    const tempMatch: Match = {
      ...m,
      rosterPlayerIds: Array.from(participantIds),
      onCourtPlayerIds: nextOnCourtIds,
      events: nextEvents,
      playerSecondsPlayed: nextSecondsPlayed,
      playerQuarterSecondsPlayed: nextQuarterSeconds,
    };

    for (const pid of participantIds) {
      const existingSec = nextSecondsPlayed[pid] || 0;
      let existingQSecSum = 0;
      for (const qMap of Object.values(nextQuarterSeconds)) {
        existingQSecSum += qMap?.[pid] || 0;
      }

      if (existingSec === 0 || existingQSecSum === 0) {
        const estimatedQ = estimatePlayerQuarterSecondsFromEvents(pid, nextEvents, tempMatch);
        const estSum = Object.values(estimatedQ).reduce((s, v) => s + v, 0);
        if (estSum > 0) {
          if (existingQSecSum === 0) {
            for (const [qStr, sec] of Object.entries(estimatedQ)) {
              const qNum = Number(qStr);
              if (sec > 0) {
                nextQuarterSeconds[qNum] = { ...(nextQuarterSeconds[qNum] || {}), [pid]: sec };
              }
            }
            matchChanged = true;
          }
          if (existingSec === 0) {
            nextSecondsPlayed[pid] = estSum;
            repairedTimeCount++;
            matchChanged = true;
          }
        } else if (existingSec > 0 && existingQSecSum === 0 && (m.currentQuarter || 1) === 1) {
          nextQuarterSeconds[1] = { ...(nextQuarterSeconds[1] || {}), [pid]: existingSec };
          matchChanged = true;
        }
      }
    }

    const nextRosterIds = Array.from(participantIds);
    if (
      nextRosterIds.length !== (m.rosterPlayerIds || []).length ||
      nextRosterIds.some((id, i) => (m.rosterPlayerIds || [])[i] !== id)
    ) {
      matchChanged = true;
    }

    if (!matchChanged) return m;

    repairedMatchesCount++;
    relinkedEventsCount += matchRelinkedEvents;

    return {
      ...m,
      rosterPlayerIds: nextRosterIds,
      onCourtPlayerIds: nextOnCourtIds,
      playerSecondsPlayed: nextSecondsPlayed,
      playerQuarterSecondsPlayed: nextQuarterSeconds,
      ...(nextBankedSeconds ? { playerBankedQuarterSeconds: nextBankedSeconds } : {}),
      ...(nextEntryClock ? { onCourtEntryClock: nextEntryClock } : {}),
      events: nextEvents,
      updatedAt: Date.now(),
    };
  });

  return {
    updatedMatches,
    targetMatchesCount,
    repairedMatchesCount,
    relinkedEventsCount,
    repairedTimeCount,
  };
}

export interface PasarellaSegmentStats {
  key: string;
  label: string;
  quarter: number;
  half: 1 | 2;
  lineupKey: string;
  lineupPlayerIds: string[];
  lineupNumbers: number[];
  ptsFor: number;
  ptsAgainst: number;
  plusMinus: number;
  fgm: number;
  fga: number;
  ftm: number;
  fta: number;
  offReb: number;
  defReb: number;
  totReb: number;
  ast: number;
  stl: number;
  blk: number;
  tov: number;
  fouls: number;
  eventsCount: number;
  wep: number;
  rating: string;
}

export interface PasarellaLineupAggregate {
  lineupKey: string;
  lineupPlayerIds: string[];
  lineupNumbers: number[];
  segmentsCount: number;
  segmentLabels: string[];
  ptsFor: number;
  ptsAgainst: number;
  plusMinus: number;
  fgm: number;
  fga: number;
  totReb: number;
  ast: number;
  stl: number;
  blk: number;
  tov: number;
  fouls: number;
  totalWep: number;
  avgWep: number;
  rating: string;
}

export function getWepRatingLabel(wep: number): string {
  if (wep >= 12) return 'Dominacja';
  if (wep >= 4) return 'Na plusie';
  if (wep > -4) return 'Wyrównana';
  return 'Do poprawy';
}

function computeWepScore(params: {
  plusMinus: number;
  totReb: number;
  ast: number;
  stl: number;
  blk: number;
  tov: number;
  fouls: number;
  missedFg: number;
  missedFt: number;
}): number {
  const raw =
    params.plusMinus * 1.5 +
    params.totReb * 1.0 +
    params.ast * 1.2 +
    params.stl * 1.5 +
    params.blk * 1.0 -
    params.tov * 1.5 -
    params.fouls * 0.5 -
    params.missedFg * 0.4 -
    params.missedFt * 0.2;
  return Number(raw.toFixed(1));
}

export function calculatePasarellaSegments(
  match: Match,
  allPlayers: Player[] = [],
  defaultSeason = '2026/2027'
): PasarellaSegmentStats[] {
  const events = match.events || [];
  if (events.length === 0) return [];

  const resolution = resolveMatchPlayerAliases(match, allPlayers, defaultSeason);
  const playerById = new Map<string, Player>();
  for (const p of allPlayers) {
    playerById.set(p.id, p);
  }
  for (const [orphanId, target] of resolution.orphanIdToTargetPlayer.entries()) {
    playerById.set(orphanId, target);
  }

  const quarterMinutes = match.quarterMinutes || 8;
  const qHalfClock = (quarterMinutes * 60) / 2;

  interface SegmentBucket {
    key: string;
    label: string;
    quarter: number;
    half: 1 | 2;
    events: MatchEvent[];
  }

  const bucketMap = new Map<string, SegmentBucket>();

  const ensureBucket = (quarter: number, half: 1 | 2): SegmentBucket => {
    const key = quarter >= 5 ? 'OT' : `Q${quarter}-${half}`;
    const label = quarter >= 5 ? 'OT' : `Q${quarter} ${half === 1 ? 'I' : 'II'}`;
    let b = bucketMap.get(key);
    if (!b) {
      b = { key, label, quarter, half, events: [] };
      bucketMap.set(key, b);
    }
    return b;
  };

  let maxQuarter = Math.min(5, Math.max(1, match.currentQuarter || 1));
  for (const e of events) {
    const q = Math.min(5, Math.max(1, e.quarter || 1));
    if (q > maxQuarter) maxQuarter = q;
  }

  for (let q = 1; q <= Math.min(4, maxQuarter); q++) {
    ensureBucket(q, 1);
    const quarterCompleted = q < maxQuarter || match.status === 'finished';
    const currentInSecondHalf =
      q === match.currentQuarter && typeof match.clockSeconds === 'number' && match.clockSeconds <= qHalfClock;
    const hasSecondHalfEvents = events.some(
      (e) => (e.quarter || 1) === q && typeof e.clockSeconds === 'number' && e.clockSeconds <= qHalfClock
    );
    if (quarterCompleted || currentInSecondHalf || hasSecondHalfEvents) {
      ensureBucket(q, 2);
    }
  }

  for (const e of events) {
    const q = Math.min(5, Math.max(1, e.quarter || 1));
    let half: 1 | 2 = 1;
    if (q <= 4 && typeof e.clockSeconds === 'number') {
      half = e.clockSeconds > qHalfClock ? 1 : 2;
    }
    const bucket = ensureBucket(q, q >= 5 ? 1 : half);
    bucket.events.push(e);
  }

  const resolveCanonicalId = (rawId: string): string => {
    const mapped = resolution.orphanIdToTargetPlayer.get(rawId);
    return mapped ? mapped.id : rawId;
  };

  const resolveNumberForId = (id: string): number | undefined => {
    const p = playerById.get(id);
    if (p) return Number(p.number);
    const unresolved = resolution.unresolvedOrphans.get(id);
    if (unresolved) return Number(unresolved.number);
    return undefined;
  };

  const sortedBuckets = Array.from(bucketMap.values()).sort(
    (a, b) => a.quarter - b.quarter || a.half - b.half
  );

  return sortedBuckets.map((bucket) => {
    let ptsFor = 0;
    let ptsAgainst = 0;
    let fgm = 0;
    let fga = 0;
    let ftm = 0;
    let fta = 0;
    let offReb = 0;
    let defReb = 0;
    let ast = 0;
    let stl = 0;
    let blk = 0;
    let tov = 0;
    let fouls = 0;

    const lineupVotes = new Map<string, { count: number; ids: string[] }>();
    let fallbackSubLineup: string[] = [];
    const actorIdsSet = new Set<string>();
    const actorNumFallback = new Map<string, number>();

    for (const e of bucket.events) {
      const { ourPts, oppPts } = getEventPoints(e);
      ptsFor += ourPts;
      ptsAgainst += oppPts;

      if (e.team === 'our') {
        if (e.playerId) {
          const cid = resolveCanonicalId(e.playerId);
          actorIdsSet.add(cid);
          if (e.playerNumber !== undefined) actorNumFallback.set(cid, Number(e.playerNumber));
        } else if (e.playerNumber !== undefined) {
          const best = findBestPlayerForMatchNumber(e.playerNumber, match, allPlayers, defaultSeason);
          const keyId = best ? best.id : `legacy-num-${e.playerNumber}`;
          actorIdsSet.add(keyId);
          actorNumFallback.set(keyId, Number(e.playerNumber));
        }
      }

      switch (e.type) {
        case '2PT_MADE':
        case '3PT_MADE':
          fgm++;
          fga++;
          break;
        case '2PT_MISS':
        case '3PT_MISS':
          fga++;
          break;
        case 'FT_MADE':
          ftm++;
          fta++;
          break;
        case 'FT_MISS':
          fta++;
          break;
        case 'OFF_REB':
          offReb++;
          break;
        case 'DEF_REB':
          defReb++;
          break;
        case 'ASSIST':
          ast++;
          break;
        case 'STEAL':
          stl++;
          break;
        case 'BLOCK':
          blk++;
          break;
        case 'TURNOVER':
          tov++;
          break;
        case 'FOUL':
          fouls++;
          break;
      }

      if (Array.isArray(e.onCourtPlayerIds) && e.onCourtPlayerIds.length > 0) {
        const normalizedIds = Array.from(new Set(e.onCourtPlayerIds.map(resolveCanonicalId))).sort();
        const isSubEvent =
          e.type === 'SUBSTITUTION' || e.type === 'SUB_IN' || e.type === 'SUB_OUT';
        if (isSubEvent) {
          fallbackSubLineup = normalizedIds;
        } else {
          const voteKey = normalizedIds.join('|');
          const cur = lineupVotes.get(voteKey);
          if (cur) cur.count++;
          else lineupVotes.set(voteKey, { count: 1, ids: normalizedIds });
        }
      }
    }

    let chosenIds: string[] = [];
    if (lineupVotes.size > 0) {
      chosenIds = Array.from(lineupVotes.values()).sort((a, b) => b.count - a.count)[0].ids;
    } else if (fallbackSubLineup.length > 0) {
      chosenIds = fallbackSubLineup;
    } else if (actorIdsSet.size > 0) {
      chosenIds = Array.from(actorIdsSet).slice(0, 5);
    }

    const withNumbers = chosenIds
      .map((id) => ({
        id,
        num: resolveNumberForId(id) ?? actorNumFallback.get(id),
      }))
      .sort((a, b) => (a.num ?? 999) - (b.num ?? 999));

    const lineupPlayerIds = withNumbers.map((x) => x.id);
    const lineupNumbers = withNumbers
      .map((x) => x.num)
      .filter((n): n is number => typeof n === 'number' && !Number.isNaN(n));
    const lineupKey = lineupNumbers.length > 0 ? lineupNumbers.join(',') : lineupPlayerIds.join(',');

    const plusMinus = ptsFor - ptsAgainst;
    const totReb = offReb + defReb;
    const wep = computeWepScore({
      plusMinus,
      totReb,
      ast,
      stl,
      blk,
      tov,
      fouls,
      missedFg: Math.max(0, fga - fgm),
      missedFt: Math.max(0, fta - ftm),
    });

    return {
      key: bucket.key,
      label: bucket.label,
      quarter: bucket.quarter,
      half: bucket.half,
      lineupKey,
      lineupPlayerIds,
      lineupNumbers,
      ptsFor,
      ptsAgainst,
      plusMinus,
      fgm,
      fga,
      ftm,
      fta,
      offReb,
      defReb,
      totReb,
      ast,
      stl,
      blk,
      tov,
      fouls,
      eventsCount: bucket.events.length,
      wep,
      rating: getWepRatingLabel(wep),
    };
  });
}

export function aggregatePasarellaLineups(
  segments: PasarellaSegmentStats[]
): PasarellaLineupAggregate[] {
  const map = new Map<string, PasarellaLineupAggregate>();

  for (const seg of segments) {
    if (!seg.lineupKey || seg.lineupNumbers.length === 0) continue;
    let agg = map.get(seg.lineupKey);
    if (!agg) {
      agg = {
        lineupKey: seg.lineupKey,
        lineupPlayerIds: seg.lineupPlayerIds,
        lineupNumbers: seg.lineupNumbers,
        segmentsCount: 0,
        segmentLabels: [],
        ptsFor: 0,
        ptsAgainst: 0,
        plusMinus: 0,
        fgm: 0,
        fga: 0,
        totReb: 0,
        ast: 0,
        stl: 0,
        blk: 0,
        tov: 0,
        fouls: 0,
        totalWep: 0,
        avgWep: 0,
        rating: 'Wyrównana',
      };
      map.set(seg.lineupKey, agg);
    }

    agg.segmentsCount++;
    agg.segmentLabels.push(seg.label);
    agg.ptsFor += seg.ptsFor;
    agg.ptsAgainst += seg.ptsAgainst;
    agg.plusMinus += seg.plusMinus;
    agg.fgm += seg.fgm;
    agg.fga += seg.fga;
    agg.totReb += seg.totReb;
    agg.ast += seg.ast;
    agg.stl += seg.stl;
    agg.blk += seg.blk;
    agg.tov += seg.tov;
    agg.fouls += seg.fouls;
    agg.totalWep = Number((agg.totalWep + seg.wep).toFixed(1));
    agg.avgWep = Number((agg.totalWep / agg.segmentsCount).toFixed(1));
    agg.rating = getWepRatingLabel(agg.avgWep);
  }

  return Array.from(map.values()).sort(
    (a, b) => b.totalWep - a.totalWep || b.plusMinus - a.plusMinus
  );
}
