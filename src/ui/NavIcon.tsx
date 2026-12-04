import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from './Theme';
export type Category = 'home' | 'lines' | 'stops' | 'settings' | 'metro' | 'news';
export function NavIcon({ kind, active = false }: { kind: Category; active?: boolean }) {
  const { colors } = useTheme();
  const color = active ? colors.accent : colors.muted;
  return <View accessible={false} style={s.icon}>
    {kind === 'lines' ? <><View style={[s.bus, { borderColor: color }]}><View style={[s.window, { borderColor: color }]} /><View style={s.lights}><View style={[s.light, { backgroundColor: color }]} /><View style={[s.light, { backgroundColor: color }]} /></View></View><View style={[s.wheel, { left: 6, backgroundColor: color }]} /><View style={[s.wheel, { right: 6, backgroundColor: color }]} /></>
      : kind === 'stops' ? <><View style={[s.pin, { borderColor: color }]}><View style={[s.dot, { backgroundColor: color }]} /></View><View style={[s.stem, { backgroundColor: color }]} /></>
      : kind === 'home' ? <><View style={[s.roof, { borderColor: color }]} /><View style={[s.house, { borderColor: color }]}><View style={[s.door, { borderColor: color }]} /></View></>
      : kind === 'metro' ? <View style={[s.metro, { borderColor: color }]}><Text style={[s.metroLetter, { color }]}>M</Text></View>
      : kind === 'news' ? <View style={[s.newspaper, { borderColor: color }]}><View style={[s.newsHeadline, { backgroundColor: color }]} />{[0, 1, 2].map(row => <View key={row} style={[s.newsLine, { backgroundColor: color }]} />)}</View>
      : <>{[0, 45, 90, 135].map(angle => <View key={angle} style={[s.gearTeeth, { backgroundColor: color, transform: [{ rotate: `${angle}deg` }] }]} />)}<View style={[s.gear, { borderColor: color, backgroundColor: active ? colors.accentSoft : colors.surface }]}><View style={[s.gearCenter, { borderColor: color }]} /></View></>}
  </View>;
}
const s = StyleSheet.create({
  icon: { width: 26, height: 26, alignItems: 'center', justifyContent: 'center' },
  bus: { width: 18, height: 20, borderWidth: 1.7, borderRadius: 5, padding: 3 }, window: { height: 7, borderBottomWidth: 1.5 },
  lights: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }, light: { width: 3, height: 2, borderRadius: 1 }, wheel: { position: 'absolute', width: 3, height: 3, borderRadius: 1, bottom: 1 },
  pin: { width: 18, height: 18, borderWidth: 1.7, borderRadius: 9, alignItems: 'center', justifyContent: 'center', marginBottom: 6 }, dot: { width: 5, height: 5, borderRadius: 3 }, stem: { position: 'absolute', width: 1.7, height: 7, bottom: 1 },
  roof: { position: 'absolute', top: 4, width: 15, height: 15, borderTopWidth: 1.7, borderLeftWidth: 1.7, borderTopLeftRadius: 2, transform: [{ rotate: '45deg' }] },
  house: { position: 'absolute', bottom: 2, width: 16, height: 13, borderWidth: 1.7, borderTopWidth: 0, borderBottomLeftRadius: 3, borderBottomRightRadius: 3, alignItems: 'center', justifyContent: 'flex-end' },
  door: { width: 5, height: 7, borderWidth: 1.3, borderBottomWidth: 0, borderTopLeftRadius: 1, borderTopRightRadius: 1 },
  metro: { width: 24, height: 24, borderWidth: 1.7, borderRadius: 6, alignItems: 'center', justifyContent: 'center' }, metroLetter: { fontSize: 16, lineHeight: 20, fontWeight: '800' },
  newspaper: { width: 22, height: 24, borderWidth: 1.7, borderRadius: 4, padding: 4, gap: 3 }, newsHeadline: { height: 3, borderRadius: 1 }, newsLine: { height: 1.5, borderRadius: 1 },
  gearTeeth: { position: 'absolute', width: 5, height: 24, borderRadius: 1 }, gear: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.7, alignItems: 'center', justifyContent: 'center' }, gearCenter: { width: 7, height: 7, borderRadius: 4, borderWidth: 1.7 },
});
