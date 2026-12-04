import AsyncStorage from '@react-native-async-storage/async-storage';
import { Link, router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Badge, useData, useOpenLine } from '../../App';
import { parseFavoriteStops, type FavoriteStop } from '../lib/favoriteStops';
import { realtimeState, type RealtimeStatus } from '../lib/feedStatus';
import { publicServiceText, type NewsData } from '../lib/infomobility';
import { useHomePreferences } from '../lib/HomePreferences';
import { GlassPressable, GlassSurface } from '../ui/Glass';
import { NavIcon } from '../ui/NavIcon';
import { useTheme, type ThemeColors } from '../ui/Theme';
import { layout, typography } from '../ui/design';

const HOME_MAX_WIDTH = 420;
const ACTION_GAP = 10;
const LOGO = require('../../assets/bus-front.png');

export function Home() {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const { width } = useWindowDimensions();
  const iconScale = width < 360 ? 1.4 : 1.55;
  const insets = useSafeAreaInsets();
  const { content, recentLines, historyError } = useHomePreferences();
  const { openLine, opening, error } = useOpenLine();
  const state = useData<RealtimeStatus>('status', 0, true);
  const status = realtimeState(state.data, state.receivedAt, Boolean(state.error));
  const checking = !state.data && !state.error;
  const feedLabel = status === 'available' ? 'Feed live' : checking ? 'Verifica feed…' : status === 'partial' ? 'Feed parziale' : status === 'unknown' ? 'Feed da verificare' : 'Feed non disponibile';
  const feedShort = status === 'available' ? 'Live' : checking ? 'Verifica' : status === 'partial' ? 'Parziale' : status === 'unknown' ? 'N/D' : 'Offline';
  const [favorites, setFavorites] = useState<FavoriteStop[]>([]);
  const [favoritesReady, setFavoritesReady] = useState(false);
  const [favoriteError, setFavoriteError] = useState('');
  useFocusEffect(useCallback(() => {
    if (content !== 'favorite-stops') return;
    let active = true;
    setFavoritesReady(false); setFavoriteError('');
    void AsyncStorage.getItem('favorite-stops').then(raw => { if (active) setFavorites(parseFavoriteStops(raw)); })
      .catch(() => { if (active) { setFavorites([]); setFavoriteError('Impossibile recuperare le fermate preferite.'); } })
      .finally(() => { if (active) setFavoritesReady(true); });
    return () => { active = false; };
  }, [content]));
  const recentMode = content === 'recent-lines';
  return <View style={[s.page, { paddingBottom: Math.max(insets.bottom, 16) }]}>
    <View style={s.header}>
      <View style={s.brand}>
        <Image source={LOGO} resizeMode="contain" accessible={false} style={[s.logo, { tintColor: colors.accent }]} />
        <Text accessibilityLabel="ROMABUS" style={s.wordmark}>ROMABUS</Text>
      </View>
      <View style={s.headerActions}>
        <View accessible accessibilityLabel={feedLabel} style={s.headerTile}>
          <View accessible={false} style={[s.feedDot, status === 'available' && s.feedLiveDot]} />
          <Text style={[s.feedText, status === 'available' && s.feedLiveText]}>{feedShort}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Impostazioni" onPress={() => router.push('/settings')} style={({ pressed }) => [s.headerTile, pressed && s.pressed]}>
          <NavIcon kind="settings" active />
        </Pressable>
      </View>
    </View>

    <View style={s.hero}>
      <Text accessibilityRole="header" style={[s.title, width < 360 && s.smallTitle]}>L’attesa ha{'\n'}<Text style={s.titleAccent}>i minuti contati.</Text></Text>
    </View>

    <GlassSurface style={[s.feature, recentMode && s.recentFeature]}>
      <Text accessibilityRole="header" style={s.featureTitle}>{recentMode ? 'Ultime ricerche' : 'Le tue fermate preferite'}</Text>
      {recentMode ? <>
        {!recentLines.length && <Text style={s.caption}>Le linee che cerchi compariranno qui.</Text>}
        {recentLines.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.recentLines}>
          {recentLines.slice(0, 6).map(line => <Pressable key={line.name} disabled={opening} accessibilityRole="button" accessibilityLabel={`Apri linea recente ${line.name}`} accessibilityState={{ disabled: opening }} onPress={() => { void openLine(line); }} style={({ pressed }) => [s.recentLine, pressed && s.pressed, opening && s.disabled]}>
            <Badge name={line.name} />
          </Pressable>)}
          {opening && <ActivityIndicator accessibilityLabel="Apertura linea" color={colors.accent} />}
        </ScrollView>}
        {!!(error || historyError) && <Text accessibilityRole="alert" style={s.caption}>{error || historyError}</Text>}
      </> : <>
        {!favoritesReady ? <ActivityIndicator accessibilityLabel="Caricamento fermate preferite" color={colors.accent} /> : favorites.length > 0 ? <View>
          {favorites.slice(0, 3).map(stop => <Pressable key={stop.stop_id} accessibilityRole="button" accessibilityLabel={`Apri fermata preferita ${stop.name}`} onPress={() => router.push({ pathname: '/stop/[stopId]', params: { stopId: stop.stop_id, stopName: stop.name } })} style={({ pressed }) => [s.favorite, pressed && s.pressed]}>
            <View style={s.favoriteLabel}><Text numberOfLines={2} style={s.favoriteName}>{stop.name}</Text><Text style={s.caption}>Fermata {stop.stop_id}</Text></View>
            <Text accessible={false} style={s.arrow}>›</Text>
          </Pressable>)}
        </View> : <Text style={s.caption}>{favoriteError || 'Aggiungi una fermata ai preferiti con la stella per ritrovarla qui.'}</Text>}
      </>}
      {!recentMode && <Pressable accessibilityRole="button" accessibilityLabel="Tutte le fermate" onPress={() => router.push('/stops')} style={({ pressed }) => [s.featureFooter, pressed && s.pressed]}>
        <Text style={s.caption}>Tutte le fermate</Text><Text accessible={false} style={s.arrow}>›</Text>
      </Pressable>}
    </GlassSurface>

    <View style={s.actions}>
      {([['lines', 'Cerca linea', '/lines'], ['stops', 'Cerca fermata', '/stops'], ['metro', 'Metro', '/metro']] as const).map(([kind, label, path]) => <View style={s.actionSlot} key={kind}>
        <GlassPressable floating accessibilityRole="button" accessibilityLabel={label} onPress={() => router.push(path)} style={[s.action, width < 360 && s.actionNarrow]}>
          <View style={[s.actionIconSpace, width < 360 && s.actionIconNarrow]}>
            <View style={{ transform: [{ scale: iconScale }] }}><NavIcon kind={kind} active /></View>
          </View>
          <Text style={[s.actionLabel, width < 360 && s.actionLabelNarrow]}>{label}</Text>
        </GlassPressable>
      </View>)}
    </View>

    <HomeNews styles={s} />

    <View style={s.footer}>
      <Text style={s.disclaimer}>ROMABUS è un progetto indipendente.{'\n'}Non è affiliato ai gestori del trasporto pubblico.{'\n'}I dati in tempo reale sono open source e forniti ufficialmente da Roma Servizi per la Mobilità.</Text>
    </View>
  </View>;
}

function HomeNews({ styles: s }: { styles: ReturnType<typeof createStyles> }) {
  const { fontScale } = useWindowDimensions();
  const state = useData<NewsData>('news', 0, true);
  const articles = useMemo(() => (state.data?.articles ?? []).slice(0, 6), [state.data]);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(true);
  const [offset] = useState(() => new Animated.Value(0));
  const rowHeight = 62 * Math.max(1, fontScale);
  const visibleCount = Math.min(3, articles.length);
  const currentIndex = index % Math.max(articles.length, 1);
  const rotating = articles.length > visibleCount;
  const slides = Array.from({ length: visibleCount + Number(rotating && !reduceMotion) },
    (_, row) => articles[(currentIndex + row) % articles.length]);

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (active) setReduceMotion(value);
    }).catch(() => {});
    const listener = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => { active = false; listener.remove(); };
  }, []);

  useFocusEffect(useCallback(() => {
    if (!rotating || paused) return;
    const advance = () => setIndex(currentIndex + 1);
    const timer = setTimeout(() => {
      if (reduceMotion) { advance(); return; }
      Animated.timing(offset, { toValue: -rowHeight, duration: 300, useNativeDriver: Platform.OS !== 'web' }).start(({ finished }) => {
        if (finished) advance();
      });
    }, 5000);
    return () => { clearTimeout(timer); offset.stopAnimation(); offset.setValue(0); };
  }, [rotating, paused, reduceMotion, currentIndex, rowHeight, offset]));

  return <GlassSurface style={s.news}>
    <View style={s.newsHeader}>
      <Pressable accessibilityRole="button" accessibilityLabel="Tutte le notizie" onPress={() => router.push('/news')} style={s.newsLink}>
        <NavIcon kind="news" active /><Text style={s.actionText}>News</Text><Text accessible={false} style={s.arrow}>›</Text>
      </Pressable>
      {rotating && <Pressable accessibilityRole="button" accessibilityLabel={paused ? 'Riprendi carosello notizie' : 'Metti in pausa carosello notizie'}
        onPress={() => setPaused(value => !value)} style={s.newsControl}>
        {paused ? <View accessible={false} style={s.newsPlay} /> : <View accessible={false} style={s.newsPause}><View style={s.newsPauseBar} /><View style={s.newsPauseBar} /></View>}
      </Pressable>}
    </View>
    {visibleCount ? <View style={[s.newsViewport, { height: visibleCount * rowHeight }]}>
      <Animated.View style={{ transform: [{ translateY: offset }] }}>
        {slides.map((article, row) => <View key={article.id} style={[s.newsSlide, { height: rowHeight }]}>
          <View style={s.newsArticle}>
            {row < visibleCount ? <Link href={article.url} target="_blank" rel="noopener noreferrer" numberOfLines={2} style={s.newsTitle}>
              {publicServiceText(article.title)}
            </Link> : <Text aria-hidden numberOfLines={2} style={s.newsTitle}>{publicServiceText(article.title)}</Text>}
          </View>
        </View>)}
      </Animated.View>
    </View> : <Text style={s.caption}>{state.data || state.error ? 'Nessuna notizia disponibile' : 'Caricamento notizie…'}</Text>}
  </GlassSurface>;
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  page: { flex: 1, width: '100%', maxWidth: HOME_MAX_WIDTH, alignSelf: 'center', paddingTop: 18, gap: 14 },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 8 }, logo: { width: 30, height: 38 }, wordmark: { fontSize: 19, fontWeight: '800', letterSpacing: 1, color: colors.accent },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerTile: { width: 44, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center', gap: 3, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  feedDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.muted },
  feedLiveDot: { backgroundColor: colors.live },
  feedText: { fontSize: 9, lineHeight: 12, fontWeight: '700', color: colors.muted },
  feedLiveText: { color: colors.live },
  hero: { marginTop: 6, marginBottom: 4 }, title: { fontSize: 32, lineHeight: 37, fontWeight: '800', letterSpacing: -1, color: colors.text }, smallTitle: { fontSize: 29, lineHeight: 34 }, titleAccent: { color: colors.accent },
  feature: { paddingHorizontal: layout.cardPadding, paddingTop: 16, borderRadius: 21, gap: 10, minHeight: 170 }, featureTitle: { ...typography.label, fontWeight: '700', color: colors.text },
  recentFeature: { minHeight: 0, paddingBottom: 16 },
  caption: { ...typography.caption, color: colors.muted }, recentLines: { flexDirection: 'row', alignItems: 'center', gap: 10 }, recentLine: { borderRadius: 12 },
  featureFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: 1, borderColor: colors.border, minHeight: 44, marginTop: 'auto', gap: 10 },
  favorite: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 58, paddingVertical: 8 }, favoriteLabel: { flex: 1, minWidth: 0, gap: 2 }, favoriteName: { ...typography.label, color: colors.text },
  actions: { flexDirection: 'row', gap: ACTION_GAP }, actionSlot: { flex: 1, minWidth: 0 }, action: { aspectRatio: 1, padding: 10, alignItems: 'flex-start', justifyContent: 'space-between', borderRadius: 18 }, actionNarrow: { padding: 8 }, actionIconSpace: { width: 46, height: 46, borderRadius: 10, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' }, actionIconNarrow: { width: 40, height: 40 }, actionLabel: { fontSize: 12, lineHeight: 16, color: colors.text, fontWeight: '700' }, actionLabelNarrow: { fontSize: 10, lineHeight: 14 }, actionText: { ...typography.label, color: colors.text, fontWeight: '700' },
  news: { borderRadius: 18, paddingHorizontal: 12, paddingVertical: 10, gap: 4 },
  newsHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  newsLink: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, alignSelf: 'flex-start' },
  newsControl: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  newsPlay: { borderLeftWidth: 9, borderTopWidth: 5, borderBottomWidth: 5, borderLeftColor: colors.muted, borderTopColor: 'transparent', borderBottomColor: 'transparent' },
  newsPause: { flexDirection: 'row', gap: 3 },
  newsPauseBar: { width: 2, height: 11, borderRadius: 1, backgroundColor: colors.muted },
  newsViewport: { overflow: 'hidden' }, newsSlide: { paddingBottom: 6 },
  newsArticle: { flex: 1, justifyContent: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 9 },
  newsTitle: { ...typography.label, color: colors.text },
  footer: { marginTop: 'auto', paddingTop: 10 }, disclaimer: { ...typography.micro, color: colors.muted },
  arrow: { fontSize: 24, lineHeight: 28, color: colors.accent },
  pressed: { opacity: 0.75 }, disabled: { opacity: 0.55 },
});
