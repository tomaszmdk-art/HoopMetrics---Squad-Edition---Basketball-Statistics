import { ClubProfile, Match, MatchEvent, Player, getPlayerSeason } from '../types/basketball';

export const hasPersonalData = (p?: Partial<Player> | null): boolean => {
  if (!p) return false;
  return Boolean(
    p.firstName?.trim() ||
    p.lastName?.trim() ||
    p.photo?.trim() ||
    p.notes?.trim()
  );
};

export const hasAnyPersonalData = (players: Array<Partial<Player>> = []): boolean => {
  return players.some((p) => hasPersonalData(p));
};

export const getPlayerFullName = (p?: Partial<Player> | null): string => {
  if (!p) return 'Zawodnik';
  const full = `${p.firstName || ''} ${p.lastName || ''}`.trim();
  if (full) return full;
  return p.number !== undefined ? `Zawodnik #${p.number}` : 'Zawodnik';
};

export const getPlayerShortName = (p?: Partial<Player> | null): string => {
  if (!p) return 'Zawodnik';
  const last = p.lastName?.trim();
  if (last) return last;
  const first = p.firstName?.trim();
  if (first) return first;
  return p.number !== undefined ? `#${p.number}` : 'Zawodnik';
};

export const findPlayerForEvent = (
  event: Pick<MatchEvent, 'playerId' | 'playerNumber'>,
  players: Player[] = [],
  targetSeason?: string
): Player | undefined => {
  if (event.playerId) {
    const byId = players.find((p) => p.id === event.playerId);
    if (byId) return byId;
  }
  if (event.playerNumber !== undefined) {
    const matchesByNumber = players.filter((p) => p.number === event.playerNumber);
    if (matchesByNumber.length === 1) return matchesByNumber[0];
    if (matchesByNumber.length > 1 && targetSeason) {
      const seasonMatches = matchesByNumber.filter(
        (p) => getPlayerSeason(p, targetSeason) === targetSeason
      );
      if (seasonMatches.length === 1) return seasonMatches[0];
    }
  }
  return undefined;
};

export const resolveEventPlayerLabel = (
  event: MatchEvent,
  players: Player[] = [],
  includePersonalData: boolean = true,
  targetSeason?: string
): string => {
  const numPrefix = event.playerNumber !== undefined ? `#${event.playerNumber}` : '';
  if (!includePersonalData) {
    return event.playerNumber !== undefined ? `Zawodnik #${event.playerNumber}` : 'Zawodnik';
  }

  const matched = findPlayerForEvent(event, players, targetSeason);
  if (matched) {
    const full = `${matched.firstName || ''} ${matched.lastName || ''}`.trim();
    if (full) {
      return numPrefix ? `${numPrefix} ${full}` : full;
    }
    return event.playerNumber !== undefined ? `Zawodnik #${event.playerNumber}` : `Zawodnik #${matched.number}`;
  }

  if (event.playerName?.trim()) {
    return numPrefix ? `${numPrefix} ${event.playerName.trim()}` : event.playerName.trim();
  }

  return event.playerNumber !== undefined ? `Zawodnik #${event.playerNumber}` : 'Zawodnik';
};

export const resolveEventAssistLabel = (
  event: MatchEvent,
  players: Player[] = [],
  includePersonalData: boolean = true
): string | undefined => {
  if (!event.assistedByPlayerId && !event.assistedByPlayerName) return undefined;

  const matched = event.assistedByPlayerId
    ? players.find((p) => p.id === event.assistedByPlayerId)
    : undefined;

  if (!includePersonalData) {
    if (matched) return `Zawodnik #${matched.number}`;
    return 'Kolega z drużyny';
  }

  if (matched) {
    const full = `${matched.firstName || ''} ${matched.lastName || ''}`.trim();
    return full ? `#${matched.number} ${full}` : `Zawodnik #${matched.number}`;
  }

  return event.assistedByPlayerName?.trim() || undefined;
};

export const stripPersonalDataFromPlayer = (p: Player): Player => ({
  id: p.id,
  teamCategory: p.teamCategory || 'TEAM',
  firstName: '',
  lastName: '',
  number: p.number,
  ...(p.position ? { position: p.position } : {}),
  ...(p.season ? { season: p.season } : {}),
  createdAt: p.createdAt,
});

export const sanitizePlayerForServer = (p: Player): Player => stripPersonalDataFromPlayer(p);

export const sanitizeMatchEventForServer = (e: MatchEvent): MatchEvent => {
  const { playerName: _pn, assistedByPlayerName: _apn, ...rest } = e;
  return rest;
};

export const sanitizeMatchForServer = (m: Match): Match => ({
  ...m,
  events: (m.events || []).map(sanitizeMatchEventForServer),
});

export const sanitizeClubProfileForServer = (c: ClubProfile): ClubProfile => ({
  ...c,
  headCoach: '',
  assistantCoach: '',
});

export const mergeServerPlayersWithLocal = (
  serverPlayers: Player[] = [],
  localPlayers: Player[] = [],
  defaultSeason = '2026/2027'
): Player[] => {
  const matchedLocalIds = new Set<string>();
  const serverIdSet = new Set(serverPlayers.map((sp) => sp.id));
  const serverNumberCounts = new Map<number, number>();
  const serverNumSeasonCounts = new Map<string, number>();

  for (const sp of serverPlayers) {
    const num = Number(sp.number);
    const spSeason = getPlayerSeason(sp, defaultSeason);
    serverNumberCounts.set(num, (serverNumberCounts.get(num) || 0) + 1);
    const key = `${num}::${spSeason}`;
    serverNumSeasonCounts.set(key, (serverNumSeasonCounts.get(key) || 0) + 1);
  }

  const pickStr = (a?: string, b?: string, c?: string): string => {
    if (a?.trim()) return a;
    if (b?.trim()) return b;
    if (c?.trim()) return c;
    return '';
  };

  const pickOpt = (a?: string, b?: string, c?: string): string | undefined => {
    if (a?.trim()) return a;
    if (b?.trim()) return b;
    if (c?.trim()) return c;
    return undefined;
  };

  const isSeasonCompatibleForNumberMatch = (sp: Player, lp: Player): boolean => {
    const spSeason = getPlayerSeason(sp, defaultSeason);
    const lpSeason = getPlayerSeason(lp, defaultSeason);
    if (spSeason === lpSeason) return true;
    // Never cross-match two players that explicitly belong to different seasons
    if (sp.season?.trim() && lp.season?.trim()) return false;
    // If local or server lacks explicit season, only cross-match when number is unique on server
    return (serverNumberCounts.get(Number(sp.number)) || 0) <= 1;
  };

  const mergedServer = serverPlayers.map((sp) => {
    const spCategory = sp.teamCategory || 'TEAM';
    const spNum = Number(sp.number);
    const spSeason = getPlayerSeason(sp, defaultSeason);
    const hasUniqueNumberInSeasonOnServer =
      (serverNumSeasonCounts.get(`${spNum}::${spSeason}`) || 0) <= 1;
    const hasUniqueNumberAcrossServer = (serverNumberCounts.get(spNum) || 0) <= 1;

    const byId = localPlayers.find((lp) => lp.id === sp.id);
    if (byId) {
      matchedLocalIds.add(byId.id);
    }

    const sameCatSeasonCandidates = localPlayers.filter(
      (lp) =>
        !matchedLocalIds.has(lp.id) &&
        Number(lp.number) === spNum &&
        (lp.teamCategory || 'TEAM') === spCategory &&
        getPlayerSeason(lp, defaultSeason) === spSeason &&
        !serverIdSet.has(lp.id)
    );
    const sameSeasonCandidates = hasUniqueNumberInSeasonOnServer
      ? localPlayers.filter(
          (lp) =>
            !matchedLocalIds.has(lp.id) &&
            Number(lp.number) === spNum &&
            getPlayerSeason(lp, defaultSeason) === spSeason &&
            !serverIdSet.has(lp.id)
        )
      : [];
    const legacyCrossSeasonCandidates = hasUniqueNumberAcrossServer
      ? localPlayers.filter(
          (lp) =>
            !matchedLocalIds.has(lp.id) &&
            Number(lp.number) === spNum &&
            isSeasonCompatibleForNumberMatch(sp, lp) &&
            !serverIdSet.has(lp.id)
        )
      : [];

    const numberCandidates =
      sameCatSeasonCandidates.length > 0
        ? sameCatSeasonCandidates
        : sameSeasonCandidates.length > 0
        ? sameSeasonCandidates
        : legacyCrossSeasonCandidates;
    const numberWithPii = numberCandidates.find((lp) => hasPersonalData(lp));
    const bestByNumber = numberWithPii || numberCandidates[0];

    // If the ID-matched record is blank locally, promote the imported/local number match that has PII
    const primaryLocal =
      byId && hasPersonalData(byId) ? byId : bestByNumber || byId;
    const secondaryLocal =
      primaryLocal && byId && primaryLocal.id !== byId.id ? byId : bestByNumber;

    if (primaryLocal) matchedLocalIds.add(primaryLocal.id);
    if (secondaryLocal) matchedLocalIds.add(secondaryLocal.id);

    localPlayers.forEach((lp) => {
      if (
        lp.id.startsWith('local-') &&
        Number(lp.number) === spNum &&
        isSeasonCompatibleForNumberMatch(sp, lp) &&
        ((lp.teamCategory || 'TEAM') === spCategory || hasUniqueNumberInSeasonOnServer)
      ) {
        matchedLocalIds.add(lp.id);
      }
    });

    if (!primaryLocal && !secondaryLocal) {
      return {
        ...sp,
        number: spNum,
        firstName: sp.firstName || '',
        lastName: sp.lastName || '',
      };
    }

    return {
      ...sp,
      number: spNum,
      season: sp.season || primaryLocal?.season || secondaryLocal?.season,
      firstName: pickStr(sp.firstName, primaryLocal?.firstName, secondaryLocal?.firstName),
      lastName: pickStr(sp.lastName, primaryLocal?.lastName, secondaryLocal?.lastName),
      photo: pickOpt(sp.photo, primaryLocal?.photo, secondaryLocal?.photo),
      notes: pickOpt(sp.notes, primaryLocal?.notes, secondaryLocal?.notes),
      position: sp.position || primaryLocal?.position || secondaryLocal?.position,
    };
  });

  const unmatchedLocalExtras = localPlayers.filter(
    (lp) => lp.id.startsWith('local-') && !matchedLocalIds.has(lp.id)
  );

  return [...mergedServer, ...unmatchedLocalExtras].sort((a, b) => a.number - b.number);
};

export const mergeServerClubWithLocal = (
  serverClub: ClubProfile,
  localClub?: ClubProfile
): ClubProfile => {
  if (!localClub) return serverClub;
  return {
    ...serverClub,
    headCoach: serverClub.headCoach?.trim() ? serverClub.headCoach : (localClub.headCoach || ''),
    assistantCoach: serverClub.assistantCoach?.trim()
      ? serverClub.assistantCoach
      : (localClub.assistantCoach || ''),
  };
};

export const createSubstitutionEvent = (
  currentMatch: Match,
  params: {
    type: 'SUBSTITUTION' | 'SUB_IN' | 'SUB_OUT';
    inPlayer?: Player;
    outPlayer?: Player;
    nextOnCourt: string[];
    eventId?: string;
  }
): MatchEvent => {
  const clockMin = Math.floor(currentMatch.clockSeconds / 60);
  const clockSec = currentMatch.clockSeconds % 60;
  const formattedClock = `${String(clockMin).padStart(2, '0')}:${String(clockSec).padStart(2, '0')}`;

  if (params.type === 'SUBSTITUTION') {
    return {
      id: params.eventId || `evt-sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      matchId: currentMatch.id,
      timestamp: Date.now(),
      quarter: currentMatch.currentQuarter,
      gameClock: formattedClock,
      clockSeconds: currentMatch.clockSeconds,
      type: 'SUBSTITUTION',
      team: 'our',
      points: 0,
      playerId: params.inPlayer?.id,
      playerNumber: params.inPlayer?.number,
      subOutPlayerId: params.outPlayer?.id,
      subOutPlayerNumber: params.outPlayer?.number,
      onCourtPlayerIds: [...params.nextOnCourt],
      ourScoreAfter: currentMatch.ourScore,
      oppScoreAfter: currentMatch.opponentScore,
    };
  }

  const target = params.type === 'SUB_IN' ? params.inPlayer : params.outPlayer;
  return {
    id: params.eventId || `evt-sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    matchId: currentMatch.id,
    timestamp: Date.now(),
    quarter: currentMatch.currentQuarter,
    gameClock: formattedClock,
    clockSeconds: currentMatch.clockSeconds,
    type: params.type,
    team: 'our',
    points: 0,
    playerId: target?.id,
    playerNumber: target?.number,
    onCourtPlayerIds: [...params.nextOnCourt],
    ourScoreAfter: currentMatch.ourScore,
    oppScoreAfter: currentMatch.opponentScore,
  };
};

export const resolveSubstitutionLabels = (
  event: MatchEvent,
  players: Player[] = [],
  includePersonalData: boolean = true
): { inLabel?: string; outLabel?: string } => {
  if (event.type === 'SUBSTITUTION') {
    const inLabel =
      event.playerId || event.playerNumber !== undefined
        ? resolveEventPlayerLabel(event, players, includePersonalData)
        : undefined;
    const outLabel =
      event.subOutPlayerId || event.subOutPlayerNumber !== undefined
        ? resolveEventPlayerLabel(
            {
              ...event,
              playerId: event.subOutPlayerId,
              playerNumber: event.subOutPlayerNumber,
              playerName: undefined,
            },
            players,
            includePersonalData
          )
        : undefined;
    return { inLabel, outLabel };
  }

  if (event.type === 'SUB_IN') {
    return {
      inLabel:
        event.playerId || event.playerNumber !== undefined
          ? resolveEventPlayerLabel(event, players, includePersonalData)
          : undefined,
    };
  }

  if (event.type === 'SUB_OUT') {
    return {
      outLabel:
        event.playerId || event.playerNumber !== undefined
          ? resolveEventPlayerLabel(event, players, includePersonalData)
          : undefined,
    };
  }

  return {};
};

