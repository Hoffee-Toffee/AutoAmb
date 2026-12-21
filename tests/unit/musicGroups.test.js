import { describe, test, expect } from 'vitest'
import { groupTracks, parseName, splitGroup } from '../../src/utils/musicGroups.js'

const R = 'mus/Dead_Space_Remake_Ingame_OST_-_'
const track = (name, duration) => ({ ...parseName(name), duration })

describe('music groups', () => {
  test('names: album, track number and title, from both naming styles', () => {
    expect(parseName(`${R}242_Leviathan_Remnant_Fight_Part_1_(CH8).opus`)).toMatchObject({ album: 'Dead Space Remake Ingame OST', num: 242, title: 'Leviathan Remnant Fight Part 1' })
    expect(parseName('mus/117. Leviathan Stage 01.mp3')).toMatchObject({ album: '', num: 117, title: 'Leviathan Stage 01' })
  })

  test('neighbours sharing two leading words group; others stay apart', () => {
    const tracks = [
      track(`${R}223_Gondola_3_(CH7).opus`, 80),
      track(`${R}226_Hunter_Part_2_Layer_1_(CH7).opus`, 143),
      track(`${R}227_Hunter_Part_2_Layer_2_(CH7).opus`, 143.2),
      track(`${R}228_Hunter_Part_2_Layer_3_(CH7).opus`, 143.1),
      track(`${R}229_Hunter_Part_2_Layer_4_(CH7).opus`, 143),
      track(`${R}230_Hunter_Part_2_Chase_(CH7).opus`, 158),
      track(`${R}241_Leviathan_Remnant_Reveal_(CH8).opus`, 33),
      track(`${R}242_Leviathan_Remnant_Fight_Part_1_(CH8).opus`, 163),
    ]
    const groups = groupTracks(tracks)
    expect(groups.map((g) => [g.name, g.tracks.length])).toEqual([['Gondola 3', 1], ['Hunter Part 2', 5], ['Leviathan Remnant', 2]])
  })

  test('the same length (within 0.5%) is stems; the rest are stages in track order', () => {
    const parts = splitGroup([
      track(`${R}226_Hunter_Part_2_Layer_1_(CH7).opus`, 143),
      track(`${R}227_Hunter_Part_2_Layer_2_(CH7).opus`, 143.5),
      track(`${R}230_Hunter_Part_2_Chase_(CH7).opus`, 158),
      track(`${R}231_Hunter_Part_2_Chase_End_(CH7).opus`, 15),
    ])
    expect(parts.map((p) => [p.kind, p.tracks.map((t) => t.num)])).toEqual([['stems', [226, 227]], ['track', [230]], ['track', [231]]])
  })
})
