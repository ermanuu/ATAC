import { router } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Button, RequestState, useData } from '../../App';
import { sourceMessage, type MetroData, type MetroDirection, type MetroLine, type NewsData } from '../lib/infomobility';
import { GlassSurface } from '../ui/Glass';
import { useTheme, type ThemeColors } from '../ui/Theme';
import { UpdateStatus } from '../ui/UpdateStatus';
import { layout, typography } from '../ui/design';
import { BulletinCard, OfficialLink } from './BulletinCard';

function metroUpdateLabel(value: string) {
  return `Aggiornato ${value.includes(' alle ') ? 'il' : 'alle'} ${value}`;
}

export function Metro() {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const state = useData<MetroData>('metro', 30000, true);
  const data = state.data;
  const directions = data?.lines.flatMap(line => line.directions) ?? [];
  const regular = directions.filter(direction => direction.status === 'regular').length;
  const known = directions.filter(direction => direction.status !== 'unknown').length;
  const summary = known
    ? regular === 8 ? '8 direzioni regolari' : `${regular} di 8 direzioni regolari`
    : 'Stato Metro non disponibile';
  const retained = Boolean(known && (data?.stale || state.error));
  const sourceLabel = retained ? 'Fonte ATAC non raggiungibile · Ultimo stato salvato' : 'Ultimo stato ATAC';
  return <View style={s.page}>
    <View style={s.header}>
      <Text accessibilityRole="header" style={[s.title, s.metroTitle]}>Metro</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Apri News" onPress={() => router.replace('/news')} style={[s.switch, s.metroSwitch]}>
        <Text style={s.link}>News ›</Text>
      </Pressable>
    </View>
    <GlassSurface style={s.summary}>
      <View accessible={false} style={[s.dot, { backgroundColor: known === 8 && regular === 8 ? colors.live : colors.muted }]} />
      <View style={s.summaryCopy}>
        <Text style={s.heading}>{summary}</Text>
        <Text style={s.caption}>{sourceLabel}{data?.sourceUpdate ? ` · ${metroUpdateLabel(data.sourceUpdate)}` : ''}</Text>
      </View>
    </GlassSurface>
    <RequestState state={state} showLoading={!data} />
    {data && [data.lines.slice(0, 2), data.lines.slice(2, 4)].map(lines =>
      <View key={lines[0]?.code} style={s.metroRow}>
        {lines.map(line => <MetroCard key={line.code} line={line} showUpdate={!data.sourceUpdate} colors={colors} styles={s} />)}
      </View>
    )}
    <OfficialLink url={data?.sourceUrl ?? 'https://www.atac.roma.it/'} label="Stato ufficiale ATAC" />
  </View>;
}

function MetroCard({ line, showUpdate, colors, styles: s }: {
  line: MetroLine; showUpdate: boolean; colors: ThemeColors; styles: ReturnType<typeof createStyles>;
}) {
  const badgeColor = line.code === 'A' ? '#b54d00' : line.code === 'C' ? '#008349' : '#006cb5';
  return <GlassSurface style={s.metroCard}>
    <View style={[s.metroHeader, { borderBottomColor: badgeColor }]}>
      <View style={[s.metroBadge, { backgroundColor: badgeColor }]}>
        <Text accessibilityRole="header" accessibilityLabel={`Metro ${line.code}`} style={s.metroCode}>{line.code}</Text>
      </View>
    </View>
    {line.directions.map((direction, index) =>
      <Direction key={direction.destination} direction={direction} divided={index > 0} colors={colors} styles={s} />
    )}
    {showUpdate && !!line.sourceUpdate && <Text style={s.caption}>{metroUpdateLabel(line.sourceUpdate)}</Text>}
  </GlassSurface>;
}

function Direction({ direction, divided, colors, styles: s }: { direction: MetroDirection; divided: boolean; colors: ThemeColors; styles: ReturnType<typeof createStyles> }) {
  const [expanded, setExpanded] = useState(false);
  const regular = direction.status === 'regular';
  const color = regular ? colors.live : direction.status === 'unknown' ? colors.muted : colors.accent;
  const label = regular ? '✓ OK' : direction.label;
  const content = <View style={s.directionRow}>
    <View style={s.destination}>
      <Text style={s.caption}>Verso</Text>
      <Text style={s.terminus}>{direction.destination}</Text>
    </View>
    <Text accessibilityLabel={direction.label} style={[s.directionStatus, { color }]}>{label}{direction.detail ? expanded ? ' ⌄' : ' ›' : ''}</Text>
  </View>;
  return <View style={divided && s.divider}>
    {direction.detail
      ? <Pressable accessibilityRole="button" accessibilityLabel={`Verso ${direction.destination}, ${direction.label}`} accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)}>{content}</Pressable>
      : content}
    {!!direction.detail && expanded && <Text style={s.caption}>{direction.detail}</Text>}
  </View>;
}

export function News() {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const state = useData<NewsData>('news', 60000, true);
  const [section, setSection] = useState('Tutte');
  const [limit, setLimit] = useState(20);
  const articles = state.data?.articles.filter(article => section === 'Tutte' || article.section === section) || [];
  const message = sourceMessage(state.data, Boolean(state.error));
  return <View style={s.page}>
    <View style={s.header}><Text accessibilityRole="header" style={s.title}>News</Text><Pressable accessibilityRole="button" accessibilityLabel="Apri Metro" onPress={() => router.replace('/metro')} style={s.switch}><Text style={s.link}>Metro ›</Text></Pressable></View>
    <Text style={s.subtitle}>Notizie e aggiornamenti da Roma Mobilità.</Text>
    <View accessibilityRole="tablist" accessibilityLabel="Categorie delle notizie" style={s.filters}>
      {['Tutte', 'Infomobilità', 'News'].map(value => <Pressable key={value} accessibilityRole="tab" accessibilityLabel={value} accessibilityState={{ selected: section === value }} aria-selected={section === value} onPress={() => { setSection(value); setLimit(20); }} style={({ pressed }) => [s.filter, section === value && s.selectedFilter, pressed && s.pressed]}><Text style={[s.filterText, section === value && s.selectedFilterText]}>{value}</Text></Pressable>)}
    </View>
    <RequestState state={state} showLoading={!state.data} />
    {state.data && <>
      <UpdateStatus timestamp={state.data.timestamp} message={message || undefined} />
      {articles.slice(0, limit).map(article => <BulletinCard key={article.id} item={article} />)}
      {!articles.length && !state.data.refreshing && <GlassSurface style={s.newsEmpty}><Text style={s.description}>{state.data.available ? 'Nessuna notizia disponibile in questa categoria.' : 'Le notizie non sono al momento disponibili.'}</Text></GlassSurface>}
      {state.data.refreshing && !articles.length && <ActivityIndicator accessibilityLabel="Aggiornamento notizie" color={colors.accent} />}
      {articles.length > limit && <Button text="Mostra altre notizie" onPress={() => setLimit(value => value + 20)} />}
      <OfficialLink url="https://romamobilita.it/news-eventi/" label="Tutte le notizie su Roma Mobilità" />
    </>}
  </View>;
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  page: { gap: layout.gap }, header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }, title: { ...typography.title, color: colors.text },
  subtitle: { ...typography.body, color: colors.muted }, caption: { ...typography.caption, color: colors.muted }, description: { ...typography.body, color: colors.muted }, link: { ...typography.label, color: colors.accent, fontWeight: '700' }, switch: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  metroTitle: { fontSize: 36, lineHeight: 44 },
  metroSwitch: { borderWidth: 1, borderColor: colors.accent, borderRadius: 24, paddingHorizontal: 14, alignSelf: 'center' },
  summary: { padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  summaryCopy: { flex: 1, gap: 2, borderLeftWidth: 1, borderColor: colors.border, paddingLeft: 12 },
  heading: { ...typography.heading, color: colors.text },
  dot: { width: 10, height: 10, borderRadius: 5 },
  metroRow: { flexDirection: 'row', gap: 10 },
  metroCard: { flex: 1, minWidth: 0, padding: 10, borderRadius: 14 },
  newsEmpty: { padding: layout.cardPadding },
  metroHeader: { paddingBottom: 8, borderBottomWidth: 2 },
  metroBadge: { width: 44, minHeight: 42, borderRadius: 9, justifyContent: 'center', alignItems: 'center' },
  metroCode: { fontSize: 23, fontWeight: '800', color: '#ffffff' },
  divider: { borderTopWidth: 1, borderColor: colors.border },
  directionRow: { minHeight: 62, paddingVertical: 8, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 6 },
  destination: { flexShrink: 1 },
  terminus: { ...typography.label, fontWeight: '800', color: colors.text },
  directionStatus: { ...typography.caption, fontWeight: '700', flexShrink: 1 },
  filters: { flexDirection: 'row', gap: 4, borderRadius: 16, padding: 4, backgroundColor: colors.surfaceAlt, borderColor: colors.border, borderWidth: 1 }, filter: { flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 12, paddingHorizontal: 4, paddingVertical: 8 }, filterText: { ...typography.caption, color: colors.muted, fontWeight: '600', textAlign: 'center' }, selectedFilter: { backgroundColor: colors.accentFill }, selectedFilterText: { color: colors.onAccent, fontWeight: '700' }, pressed: { opacity: 0.7 },
});
