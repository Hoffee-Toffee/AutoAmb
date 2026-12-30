function test(len) {
  const tempFile = 'Temp'
  const tempA = 'TempA'
  const tempB = 'TempB'

  console.log(`n = ${len}:`)
  for (let i = 0; i < len; i++) {
    let outputFile =
      len % 2 === 1 && i === 0
        ? tempFile
        : len % 2 === 0 && i === 1
        ? tempB
        : tempA

    console.log(`  P(${i}) -> ${outputFile}`)

    if (i > 0) {
      let mergeFile =
        len % 2 === 0 && i == 1 ? tempA : len % 2 === i % 2 ? tempFile : tempB
      let mergeOutput = len % 2 === i % 2 ? tempB : tempFile

      console.log(`  M(${outputFile}, ${mergeFile}) -> ${mergeOutput}`)
    }
  }
}

for (let i = 0; i < 10; i++) {
  test(i)
  console.log(`\n`)
}
